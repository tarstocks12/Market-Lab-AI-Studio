import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";

const OperationType = {
  CREATE: "create",
  UPDATE: "update",
  DELETE: "delete",
  LIST: "list",
  GET: "get",
  WRITE: "write",
};

let app = null;
let auth = null;
let db = null;
let currentUser = null;
let ready = false;
let configured = false;
let syncedDates = new Set();

// Single-flight guards prevent concurrent signInWithPopup + onAuthStateChanged
// or multi-click races from sending duplicate create writes that become invalid updates.
let profileEnsuredUid = null;
let profileInFlightUid = null;
let profileInFlight = null;
let syncInFlight = null;
const lockingInFlight = new Map();

function resetSessionGuards() {
  profileEnsuredUid = null;
  profileInFlightUid = null;
  profileInFlight = null;
  syncInFlight = null;
  lockingInFlight.clear();
  syncedDates.clear();
}

function handleFirestoreError(error, operationType, path) {
  const u = auth?.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: u?.uid ?? null,
      email: u?.email ?? null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId ?? null,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error("Firestore Error:", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function notifyAuthState() {
  window.dispatchEvent(
    new CustomEvent("fb-auth-change", {
      detail: {
        ready,
        configured,
        user: currentUser
          ? {
              uid: currentUser.uid,
              displayName: currentUser.displayName || "Market Lab User",
              emailVerified: Boolean(currentUser.emailVerified),
            }
          : null,
        syncedDates: Array.from(syncedDates),
      },
    })
  );
}

async function testConnection() {
  if (!db) return;
  try {
    await getDocFromServer(doc(db, "test", "connection"));
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      console.error("Please check your Firebase configuration.");
    }
  }
}

async function ensureUserProfile(user) {
  if (!db || !user || !user.emailVerified) return false;
  if (profileEnsuredUid === user.uid) return true;
  if (profileInFlight && profileInFlightUid === user.uid) {
    return profileInFlight;
  }

  const uid = user.uid;
  const path = `users/${uid}`;
  const ref = doc(db, "users", uid);

  profileInFlightUid = uid;
  profileInFlight = (async () => {
    let snap;
    try {
      snap = await getDoc(ref);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }

    if (snap && snap.exists()) {
      profileEnsuredUid = uid;
      return true;
    }

    const safeName =
      String(user.displayName || "Market Lab Trader")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120) || "Trader";

    try {
      await setDoc(ref, {
        uid,
        displayName: safeName,
        role: "member",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      profileEnsuredUid = uid;
      return true;
    } catch (error) {
      // Cross-tab first-login race: if another tab created the profile milliseconds earlier,
      // setDoc is evaluated as an update (denied because createdAt is immutable). Verify on server.
      if (error && error.code === "permission-denied") {
        try {
          const check = await getDocFromServer(ref);
          if (check.exists()) {
            profileEnsuredUid = uid;
            return true;
          }
        } catch {
          // Fall through to report the original create permission error.
        }
      }
      handleFirestoreError(error, OperationType.CREATE, path);
    }
    return false;
  })();

  try {
    return await profileInFlight;
  } finally {
    if (profileInFlightUid === uid) {
      profileInFlight = null;
      profileInFlightUid = null;
    }
  }
}

function stripUndefined(val) {
  if (val === undefined) return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (Array.isArray(val)) return val.map((item) => stripUndefined(item));
  if (val && typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) out[k] = stripUndefined(v);
    }
    return out;
  }
  return val;
}

function sanitizeArchiveForBlueprint(payload, uid) {
  const dateKey = String(payload.dateKey || "").slice(0, 10);
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) {
    throw new Error("Invalid archive dateKey");
  }
  const mins = Array.isArray(payload.mins) && payload.mins.length
    ? payload.mins.slice(0, 80).map((n) => (Number.isFinite(Number(n)) ? Number(n) : 0))
    : [0, 5];
  const indices = {};
  for (const k of ["NIFTY", "BANKNIFTY", "SENSEX"]) {
    if (payload.indices && payload.indices[k]) {
      indices[k] = stripUndefined(payload.indices[k]);
    }
  }
  const stocks = Array.isArray(payload.stocks)
    ? payload.stocks.slice(0, 160).map((s) => stripUndefined(s))
    : [];
  const cleanSymList = (arr) =>
    Array.isArray(arr)
      ? arr
          .slice(0, 20)
          .map((s) => String(s || "").trim().slice(0, 32))
          .filter(Boolean)
      : [];

  const rawLabel = String(payload.label || dateKey).trim().slice(0, 40);
  const label = rawLabel.length >= 3 ? rawLabel : dateKey;

  const rawSource = String(payload.source || "nse-history").trim().slice(0, 40);
  const source = rawSource.length >= 2 ? rawSource : "nse-history";

  const layaMeta = {};
  if (payload.layaMeta && typeof payload.layaMeta === "object") {
    for (const [k, v] of Object.entries(payload.layaMeta).slice(0, 20)) {
      if (v !== undefined) layaMeta[k] = stripUndefined(v);
    }
  }

  return {
    ownerId: uid,
    dateKey,
    label,
    status: payload.status === "live" ? "live" : "locked",
    schemaVersion: 1,
    source,
    mins,
    indices,
    stocks,
    bullTop20: cleanSymList(payload.bullTop20),
    bearTop20: cleanSymList(payload.bearTop20),
    layaBullTop20: cleanSymList(payload.layaBullTop20),
    layaBearTop20: cleanSymList(payload.layaBearTop20),
    layaMeta,
  };
}

/**
 * Hydrates a locked Firestore archive document back into the full Smart Money / Laya Intel
 * dashboard snapshot schema (including 5-minute intraday replay paths and locked EOD rankings).
 */
function hydrateArchiveToSnapshot(arch, isLaya) {
  const mins = Array.isArray(arch.mins) && arch.mins.length ? arch.mins : [0, 375];
  const parseStruct = (s) => {
    if (!s || typeof s !== "string") return null;
    const [type, dir, time] = s.split("|");
    return type && dir ? { type, dir, time: time || "15:15" } : null;
  };

  const stocks = (arch.stocks || []).map((st) => {
    const pts = Array.isArray(st.pts) ? st.pts : [];
    const path = mins.map((m, i) => [m, Number(((pts[i] ?? 0) / 100).toFixed(3))]);
    const fo = path.length ? path[path.length - 1][1] : 0;
    const o = Number(st.o) || 100;
    const p = Number(st.p) || o;
    const c = Number(st.c) || o * (1 + fo / 100);
    const rng = Math.max(0.6, Number(st.r) || 2.1);
    const pct = Number((((c / p) - 1) * 100).toFixed(2));
    const disp = Number((fo / rng).toFixed(2));

    // Reconstruct compact OHLC ladder bars from the archived 5m path
    const bars = [];
    for (let i = 0; i < path.length; i++) {
      const px = Number((o * (1 + path[i][1] / 100)).toFixed(2));
      const prevPx = i > 0 ? bars[i - 1][3] : o;
      bars.push([prevPx, Math.max(prevPx, px), Math.min(prevPx, px), px]);
    }
    const ev = (st.ev || []).map((v) => [Math.abs(Number(v) || 0), Number(v) >= 0 ? 1 : -1]);
    const read = {
      struct: parseStruct(st.st),
      ob: st.ob != null ? { dist_pct: Number(st.ob), dir: Number(st.obd || 0) } : null,
      fvg: st.fvg != null ? { dist_pct: Number(st.fvg), dir: Number(st.fvgd || 0) } : null,
      ev,
    };
    const trail = path.length > 4 ? path[path.length - 4][1] : null;
    const baseRow = {
      sym: st.sym,
      name: st.sym,
      sector: st.sec || "OTHERS",
      ltp: Number(c.toFixed(2)),
      prev: Number(p.toFixed(2)),
      open: Number(o.toFixed(2)),
      high: Math.max(...bars.map((b) => b[1]), c),
      low: Math.min(...bars.map((b) => b[2]), c),
      pct,
      from_open: Number(fo.toFixed(2)),
      disp,
      avg_range: rng,
      path,
      bars,
      liq: Array.isArray(st.lq) ? st.lq : [],
      trail,
      rank: 999,
      side: fo > 0 ? "bull" : "bear",
      read,
    };

    if (isLaya && st.ly) {
      const ly = st.ly;
      baseRow.laya = {
        action: ly.act || "ABSTAIN",
        direction: ly.ab ? "NEUTRAL" : fo > 0 ? "BULL" : "BEAR",
        regime: ly.reg || "Chop / Abstain",
        conviction: ly.ft >= 78 && ly.tr <= 28 ? "Institutional" : ly.ft >= 68 ? "High" : ly.ft >= 58 ? "Moderate" : "Low",
        followThroughProb: Number(ly.ft) || 0,
        trapRisk: Number(ly.tr) || 0,
        choiceConfidence: Math.min(96, Math.max(55, Number(ly.ft) || 60)),
        abstained: Boolean(ly.ab),
        unbound: false,
        layaScore: Number(ly.sc) || 0,
        pillarsAligned: ly.ab ? 1 : 4,
        reason: ly.rsn || "",
        primaryRank: Number(ly.pr) || null,
        primarySide: fo > 0 ? "bull" : "bear",
        layaRank: Number(ly.rk) || null,
        rankDelta: ly.pr != null && ly.rk != null ? Number(ly.pr) - Number(ly.rk) : 0,
        variation: ly.vr || "HELD",
      };
    }
    return baseRow;
  });

  // Sort stocks strictly according to the locked archive
  let bull, bear;
  if (isLaya) {
    bull = stocks
      .filter((s) => s.from_open > 0)
      .sort((a, b) => (a.laya?.layaRank ?? 999) - (b.laya?.layaRank ?? 999));
    bear = stocks
      .filter((s) => s.from_open <= 0)
      .sort((a, b) => (a.laya?.layaRank ?? 999) - (b.laya?.layaRank ?? 999));
  } else {
    bull = stocks.filter((s) => s.from_open > 0).sort((a, b) => b.disp - a.disp);
    bear = stocks.filter((s) => s.from_open <= 0).sort((a, b) => a.disp - b.disp);
  }
  bull.forEach((s, i) => {
    s.side = "bull";
    s.rank = i + 1;
  });
  bear.forEach((s, i) => {
    s.side = "bear";
    s.rank = i + 1;
  });

  const bySec = {};
  stocks.forEach((s) => (bySec[s.sector] = bySec[s.sector] || []).push(s));
  const sectors = Object.entries(bySec)
    .map(([name, v]) => ({
      name,
      pct: Number((v.reduce((a, s) => a + s.pct, 0) / v.length).toFixed(2)),
      up: v.filter((s) => s.pct > 0).length,
      down: v.filter((s) => s.pct < 0).length,
      n: v.length,
    }))
    .sort((a, b) => b.pct - a.pct);

  const indices = {};
  for (const k of ["NIFTY", "BANKNIFTY", "SENSEX"]) {
    const ix = arch.indices?.[k];
    if (!ix) continue;
    const pts = Array.isArray(ix.pts) ? ix.pts : [];
    const path = mins.map((m, i) => [m, Number(((pts[i] ?? 0) / 100).toFixed(3))]);
    const o = Number(ix.open) || Number(ix.ltp) || 1;
    const bars = [];
    for (let i = 0; i < path.length; i++) {
      const px = Number((o * (1 + path[i][1] / 100)).toFixed(2));
      const prevPx = i > 0 ? bars[i - 1][3] : o;
      bars.push([prevPx, Math.max(prevPx, px), Math.min(prevPx, px), px]);
    }
    indices[k] = {
      sym: k,
      ltp: Number(ix.ltp),
      prev: Number(ix.prev),
      open: o,
      pct: Number(ix.pct),
      from_open: Number(ix.fo),
      delay: ix.delay || 3,
      expiry: ix.exp || arch.dateKey,
      path,
      bars,
      read: {
        struct: parseStruct(ix.st),
        ob: ix.ob != null ? { dist_pct: Number(ix.ob) } : null,
        fvg: null,
        liq: { swept: Array.isArray(ix.lq) ? ix.lq : [] },
        ev: [],
      },
    };
  }

  const out = {
    time: `${arch.dateKey}T10:00:00.000Z`,
    dateKey: arch.dateKey,
    dateLabel: arch.label,
    historical: true,
    firestoreLocked: arch.status === "locked",
    market: "archive",
    errors: 0,
    indices,
    stocks,
    bull: bull.map((s) => s.sym),
    bear: bear.map((s) => s.sym),
    sectors,
  };

  if (isLaya) {
    const primaryBullSet = new Set(arch.bullTop20 || []);
    const primaryBearSet = new Set(arch.bearTop20 || []);
    const layaBullSet = new Set(bull.slice(0, 20).map((s) => s.sym));
    const layaBearSet = new Set(bear.slice(0, 20).map((s) => s.sym));

    const bullAdded = bull.slice(0, 20).filter((s) => !primaryBullSet.has(s.sym));
    const bullDropped = stocks
      .filter((s) => primaryBullSet.has(s.sym) && !layaBullSet.has(s.sym))
      .sort((a, b) => (a.laya?.primaryRank ?? 99) - (b.laya?.primaryRank ?? 99));
    const bearAdded = bear.slice(0, 20).filter((s) => !primaryBearSet.has(s.sym));
    const bearDropped = stocks
      .filter((s) => primaryBearSet.has(s.sym) && !layaBearSet.has(s.sym))
      .sort((a, b) => (a.laya?.primaryRank ?? 99) - (b.laya?.primaryRank ?? 99));

    out.engine = "laya";
    out.laya_meta = {
      model: "Laya System-1 RLCD (Firestore Immutable Archive)",
      tempChoice: arch.layaMeta?.tempChoice ?? 0.85,
      tempNoul: arch.layaMeta?.tempNoul ?? 0.92,
      bullQualified: arch.layaMeta?.bullQualified ?? bull.filter((s) => !s.laya?.abstained).length,
      bullAbstained: arch.layaMeta?.bullAbstained ?? bull.filter((s) => s.laya?.abstained).length,
      bearQualified: arch.layaMeta?.bearQualified ?? bear.filter((s) => !s.laya?.abstained).length,
      bearAbstained: arch.layaMeta?.bearAbstained ?? bear.filter((s) => s.laya?.abstained).length,
      bullOverlapCount: 20 - bullAdded.length,
      bearOverlapCount: 20 - bearAdded.length,
      bullAdded: bullAdded.map((s) => ({
        sym: s.sym,
        layaRank: s.rank,
        primaryRank: s.laya?.primaryRank,
        action: s.laya?.action || "LONG",
        ft: s.laya?.followThroughProb ?? 0,
        trap: s.laya?.trapRisk ?? 0,
        reason: s.laya?.reason || "",
      })),
      bullDropped: bullDropped.map((s) => ({
        sym: s.sym,
        primaryRank: s.laya?.primaryRank,
        layaRank: s.rank,
        action: s.laya?.action || "ABSTAIN",
        ft: s.laya?.followThroughProb ?? 0,
        trap: s.laya?.trapRisk ?? 0,
        abstained: Boolean(s.laya?.abstained),
        reason: s.laya?.reason || "",
      })),
      bearAdded: bearAdded.map((s) => ({
        sym: s.sym,
        layaRank: s.rank,
        primaryRank: s.laya?.primaryRank,
        action: s.laya?.action || "SHORT",
        ft: s.laya?.followThroughProb ?? 0,
        trap: s.laya?.trapRisk ?? 0,
        reason: s.laya?.reason || "",
      })),
      bearDropped: bearDropped.map((s) => ({
        sym: s.sym,
        primaryRank: s.laya?.primaryRank,
        layaRank: s.rank,
        action: s.laya?.action || "ABSTAIN",
        ft: s.laya?.followThroughProb ?? 0,
        trap: s.laya?.trapRisk ?? 0,
        abstained: Boolean(s.laya?.abstained),
        reason: s.laya?.reason || "",
      })),
    };
  }
  return out;
}

async function getLockedArchiveSnapshot(dateKey, isLaya) {
  if (!db || !currentUser || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) return null;
  const ok = await ensureUserProfile(currentUser);
  if (!ok) return null;
  const path = `users/${currentUser.uid}/archives/${dateKey}`;
  try {
    const snap = await getDoc(doc(db, "users", currentUser.uid, "archives", dateKey));
    if (!snap.exists()) return null;
    const data = snap.data();
    syncedDates.add(dateKey);
    return hydrateArchiveToSnapshot(data, isLaya);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
    return null;
  }
}

async function lockArchiveInFirestore(archivePayload) {
  if (!db || !currentUser || !currentUser.emailVerified || !archivePayload?.dateKey) return false;
  const uid = currentUser.uid;
  const dateKey = String(archivePayload.dateKey).slice(0, 10);
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey)) return false;

  const lockKey = `${uid}:${dateKey}`;
  if (lockingInFlight.has(lockKey)) {
    return lockingInFlight.get(lockKey);
  }

  const job = (async () => {
    const ok = await ensureUserProfile(currentUser);
    if (!ok) return false;

    const path = `users/${uid}/archives/${dateKey}`;
    const ref = doc(db, "users", uid, "archives", dateKey);

    let existing;
    try {
      existing = await getDoc(ref);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
      return false;
    }

    if (existing.exists()) {
      const cur = existing.data();
      if (cur.status === "locked") {
        syncedDates.add(dateKey);
        return true; // Terminally locked: never mutate!
      }
      // Transition live -> locked without touching immutable ownerId, dateKey, schemaVersion, or createdAt
      const clean = sanitizeArchiveForBlueprint({ ...archivePayload, status: "locked" }, uid);
      try {
        await updateDoc(ref, {
          status: "locked",
          label: clean.label,
          source: clean.source,
          mins: clean.mins,
          indices: clean.indices,
          stocks: clean.stocks,
          bullTop20: clean.bullTop20,
          bearTop20: clean.bearTop20,
          layaBullTop20: clean.layaBullTop20,
          layaBearTop20: clean.layaBearTop20,
          layaMeta: clean.layaMeta,
          updatedAt: serverTimestamp(),
        });
        syncedDates.add(dateKey);
        notifyAuthState();
        return true;
      } catch (error) {
        if (error && error.code === "permission-denied") {
          try {
            const check = await getDocFromServer(ref);
            if (check.exists() && check.data().status === "locked") {
              syncedDates.add(dateKey);
              notifyAuthState();
              return true;
            }
          } catch {
            // Fall through to report original error
          }
        }
        handleFirestoreError(error, OperationType.UPDATE, path);
        return false;
      }
    }

    const clean = sanitizeArchiveForBlueprint({ ...archivePayload, status: "locked" }, uid);
    try {
      await setDoc(ref, {
        ...clean,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      syncedDates.add(dateKey);
      notifyAuthState();
      return true;
    } catch (error) {
      if (error && error.code === "permission-denied") {
        try {
          const check = await getDocFromServer(ref);
          if (check.exists() && check.data().status === "locked") {
            syncedDates.add(dateKey);
            notifyAuthState();
            return true;
          }
        } catch {
          // Fall through to report original error
        }
      }
      handleFirestoreError(error, OperationType.CREATE, path);
      return false;
    }
  })();

  lockingInFlight.set(lockKey, job);
  try {
    return await job;
  } finally {
    if (lockingInFlight.get(lockKey) === job) {
      lockingInFlight.delete(lockKey);
    }
  }
}

async function syncPreviousFiveDays() {
  if (!db || !currentUser || !currentUser.emailVerified) return;
  if (syncInFlight) return syncInFlight;

  const uid = currentUser.uid;
  syncInFlight = (async () => {
    try {
      const ok = await ensureUserProfile(currentUser);
      if (!ok) return;
      const meta = await (await fetch("/api/sm/history/dates")).json();
      const days = meta.days || [];
      for (const d of days) {
        if (!currentUser || currentUser.uid !== uid) return;
        const ref = doc(db, "users", uid, "archives", d.dateKey);
        const snap = await getDoc(ref);
        if (snap.exists() && snap.data().status === "locked") {
          syncedDates.add(d.dateKey);
          continue;
        }
        const hist = await (await fetch(`/api/sm/history?date=${encodeURIComponent(d.dateKey)}`)).json();
        if (hist?.archivePayload) {
          await lockArchiveInFirestore(hist.archivePayload);
        }
      }
      notifyAuthState();
    } catch (e) {
      console.warn("5-day Firestore sync deferred:", e?.message || e);
    }
  })();

  try {
    await syncInFlight;
  } finally {
    syncInFlight = null;
  }
}

async function signInGoogle() {
  if (!auth) return null;
  const provider = new GoogleAuthProvider();
  const cred = await signInWithPopup(auth, provider);
  if (cred?.user) {
    currentUser = cred.user;
    notifyAuthState();
    if (cred.user.emailVerified) {
      // Single-flight deduplicated with onAuthStateChanged
      await ensureUserProfile(cred.user);
      syncPreviousFiveDays();
    }
  }
  return cred?.user || null;
}

async function signOutUser() {
  if (!auth) return;
  await signOut(auth);
  currentUser = null;
  resetSessionGuards();
  notifyAuthState();
}

async function initFirebaseArchive() {
  try {
    const cfg = await (await fetch("/api/firebase-config", { cache: "no-store" })).json();
    if (!cfg || !cfg.configured || !cfg.apiKey) {
      ready = true;
      configured = false;
      notifyAuthState();
      return;
    }
    app = initializeApp({
      apiKey: cfg.apiKey,
      authDomain: cfg.authDomain,
      projectId: cfg.projectId,
      storageBucket: cfg.storageBucket,
      messagingSenderId: cfg.messagingSenderId,
      appId: cfg.appId,
    });
    db = getFirestore(app, cfg.firestoreDatabaseId);
    auth = getAuth(app);
    configured = true;

    testConnection();

    onAuthStateChanged(auth, async (user) => {
      const prevUid = currentUser?.uid || null;
      const nextUid = user?.uid || null;
      if (prevUid !== nextUid) {
        resetSessionGuards();
      }
      currentUser = user || null;
      ready = true;
      notifyAuthState();
      if (user && user.emailVerified) {
        syncPreviousFiveDays();
      }
    });
  } catch (e) {
    console.error("Firebase init failed:", e);
    ready = true;
    configured = false;
    notifyAuthState();
  }
}

window.FB_ARCHIVE = {
  isReady: () => ready,
  isConfigured: () => configured,
  getUser: () => currentUser,
  isDateLocked: (dateKey) => syncedDates.has(dateKey),
  signIn: signInGoogle,
  signOut: signOutUser,
  getLockedArchiveSnapshot,
  lockArchiveInFirestore,
  syncPreviousFiveDays,
};

initFirebaseArchive();
