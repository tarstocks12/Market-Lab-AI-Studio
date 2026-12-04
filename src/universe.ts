export interface SectorDef {
  name: string;
  index: string;
  group: string;
  sector?: string[];
  industry?: string[];
  basic?: string[];
  not_basic?: string[];
}

export interface StockMeta {
  sym: string;
  name: string;
  macro: string;
  sector: string;
  industry: string;
  basic: string;
  smSector: string;
  index: string;
  mcap: number; // in INR
  pe: number;
  sector_pe: number;
  delivery: number;
}

export const GROUPS = [
  "Tech & media",
  "Financials",
  "Healthcare",
  "Consumption",
  "Commodities & energy",
  "Industrials & PSU",
];

export const SECTORS: SectorDef[] = [
  { name: "Energy", index: "NIFTY ENERGY", group: "Commodities & energy", sector: ["Oil Gas & Consumable Fuels", "Power"] },
  { name: "Infra", index: "NIFTY INFRASTRUCTURE", group: "Industrials & PSU", sector: ["Construction", "Capital Goods"] },
  { name: "Cons Durables", index: "NIFTY CONSUMER DURABLES", group: "Consumption", sector: ["Consumer Durables"] },
  { name: "Metal", index: "NIFTY METAL", group: "Commodities & energy", sector: ["Metals & Mining"] },
  { name: "Tourism", index: "NIFTY INDIA TOURISM", group: "Consumption", basic: ["Hotels & Resorts", "Airline", "Tour, Travel Related Services", "Restaurants", "Airport & Airport services"] },
  { name: "Defence", index: "NIFTY INDIA DEFENCE", group: "Industrials & PSU", basic: ["Aerospace & Defense", "Ship Building & Allied Services", "Explosives"] },
  { name: "Auto", index: "NIFTY AUTO", group: "Consumption", sector: ["Automobile and Auto Components"] },
  { name: "Chemicals", index: "NIFTY CHEMICALS", group: "Commodities & energy", sector: ["Chemicals"] },
  { name: "PSU Bank", index: "NIFTY PSU BANK", group: "Financials", basic: ["Public Sector Bank"] },
  { name: "Cap Markets", index: "NIFTY CAPITAL MARKETS", group: "Financials", industry: ["Capital Markets"] },
  { name: "Realty", index: "NIFTY REALTY", group: "Consumption", sector: ["Realty"] },
  { name: "FMCG", index: "NIFTY FMCG", group: "Consumption", sector: ["Fast Moving Consumer Goods"] },
  { name: "Fin Services", index: "NIFTY FINANCIAL SERVICES", group: "Financials", sector: ["Financial Services"], not_basic: ["Private Sector Bank", "Public Sector Bank"] },
  { name: "Healthcare", index: "NIFTY HEALTHCARE INDEX", group: "Healthcare", sector: ["Healthcare"], not_basic: ["Pharmaceuticals"] },
  { name: "IT", index: "NIFTY IT", group: "Tech & media", sector: ["Information Technology"] },
  { name: "Bank", index: "NIFTY BANK", group: "Financials", industry: ["Banks"] },
  { name: "Pharma", index: "NIFTY PHARMA", group: "Healthcare", basic: ["Pharmaceuticals"] },
  { name: "Media", index: "NIFTY MEDIA", group: "Tech & media", sector: ["Media Entertainment & Publication"] },
  { name: "Cement", index: "NIFTY CEMENT", group: "Commodities & energy", sector: ["Construction Materials"] },
  { name: "Telecom", index: "NIFTY TELECOM", group: "Tech & media", sector: ["Telecommunication"] },
];

export const YAHOO_INDICES: Record<string, string> = {
  "NIFTY 50": "^NSEI",
  "NIFTY BANK": "^NSEBANK",
  "NIFTY IT": "^CNXIT",
  "NIFTY AUTO": "^CNXAUTO",
  "NIFTY PHARMA": "^CNXPHARMA",
  "NIFTY FMCG": "^CNXFMCG",
  "NIFTY METAL": "^CNXMETAL",
  "NIFTY REALTY": "^CNXREALTY",
  "NIFTY ENERGY": "^CNXENERGY",
  "NIFTY PSU BANK": "^CNXPSUBANK",
  "NIFTY MEDIA": "^CNXMEDIA",
  "NIFTY INFRASTRUCTURE": "^CNXINFRA",
  "NIFTY FINANCIAL SERVICES": "NIFTY_FIN_SERVICE.NS",
  "NIFTY HEALTHCARE INDEX": "NIFTY_HEALTHCARE.NS",
  "NIFTY CONSUMER DURABLES": "NIFTY_CONSR_DURBL.NS",
};

export const SM_INDICES: Record<string, string> = {
  NIFTY: "^NSEI",
  BANKNIFTY: "^NSEBANK",
  SENSEX: "^BSESN",
};

const CR = 1e7;

// Comprehensive NSE F&O + Nifty 500 liquid universe covering all 20 sectors
type RawStock = [string, string, string, string, string, string, string, string, number, number, number];
// [sym, name, macro, sector, industry, basic, smSector, index, mcapCr, pe, sectorPe]
const RAW_STOCKS: RawStock[] = [
  // Energy (Oil & Gas + Power)
  ["RELIANCE", "Reliance Industries Ltd.", "Energy", "Oil Gas & Consumable Fuels", "Petroleum Products", "Refineries & Marketing", "OIL & GAS", "NIFTY 50", 1780000, 24.5, 16.2],
  ["ONGC", "Oil & Natural Gas Corporation Ltd.", "Energy", "Oil Gas & Consumable Fuels", "Oil", "Oil Exploration & Production", "OIL & GAS", "NIFTY 50", 315000, 7.8, 16.2],
  ["IOC", "Indian Oil Corporation Ltd.", "Energy", "Oil Gas & Consumable Fuels", "Petroleum Products", "Refineries & Marketing", "OIL & GAS", "NIFTY 100", 198000, 9.4, 16.2],
  ["BPCL", "Bharat Petroleum Corporation Ltd.", "Energy", "Oil Gas & Consumable Fuels", "Petroleum Products", "Refineries & Marketing", "OIL & GAS", "NIFTY 50", 132000, 8.9, 16.2],
  ["GAIL", "GAIL (India) Ltd.", "Energy", "Oil Gas & Consumable Fuels", "Gas", "Gas Transmission/Marketing", "OIL & GAS", "NIFTY 100", 128000, 12.6, 16.2],
  ["NTPC", "NTPC Ltd.", "Utilities", "Power", "Power", "Power Generation", "POWER", "NIFTY 50", 356000, 16.4, 21.0],
  ["POWERGRID", "Power Grid Corporation of India Ltd.", "Utilities", "Power", "Power", "Power - Transmission", "POWER", "NIFTY 50", 292000, 18.2, 21.0],
  ["TATAPOWER", "Tata Power Company Ltd.", "Utilities", "Power", "Power", "Integrated Power Utilities", "POWER", "NIFTY 100", 134000, 31.5, 21.0],
  ["ADANIPOWER", "Adani Power Ltd.", "Utilities", "Power", "Power", "Power Generation", "POWER", "NIFTY 100", 215000, 16.8, 21.0],
  ["COALINDIA", "Coal India Ltd.", "Energy", "Oil Gas & Consumable Fuels", "Consumable Fuels", "Coal", "OIL & GAS", "NIFTY 50", 242000, 7.2, 16.2],

  // Private & Major Banks
  ["HDFCBANK", "HDFC Bank Ltd.", "Financial Services", "Financial Services", "Banks", "Private Sector Bank", "BANK", "NIFTY 50", 1360000, 19.2, 16.8],
  ["ICICIBANK", "ICICI Bank Ltd.", "Financial Services", "Financial Services", "Banks", "Private Sector Bank", "BANK", "NIFTY 50", 925000, 18.8, 16.8],
  ["AXISBANK", "Axis Bank Ltd.", "Financial Services", "Financial Services", "Banks", "Private Sector Bank", "BANK", "NIFTY 50", 362000, 13.4, 16.8],
  ["KOTAKBANK", "Kotak Mahindra Bank Ltd.", "Financial Services", "Financial Services", "Banks", "Private Sector Bank", "BANK", "NIFTY 50", 392000, 17.6, 16.8],
  ["INDUSINDBK", "IndusInd Bank Ltd.", "Financial Services", "Financial Services", "Banks", "Private Sector Bank", "BANK", "NIFTY 50", 78000, 10.2, 16.8],
  ["FEDERALBNK", "The Federal Bank Ltd.", "Financial Services", "Financial Services", "Banks", "Private Sector Bank", "BANK", "NIFTY BANK", 48000, 11.9, 16.8],
  ["IDFCFIRSTB", "IDFC First Bank Ltd.", "Financial Services", "Financial Services", "Banks", "Private Sector Bank", "BANK", "NIFTY BANK", 52000, 18.4, 16.8],
  ["AUBANK", "AU Small Finance Bank Ltd.", "Financial Services", "Financial Services", "Banks", "Private Sector Bank", "BANK", "NIFTY BANK", 46000, 22.1, 16.8],

  // PSU Banks
  ["SBIN", "State Bank of India", "Financial Services", "Financial Services", "Banks", "Public Sector Bank", "PSU BANK", "NIFTY 50", 715000, 9.8, 10.5],
  ["BANKBARODA", "Bank of Baroda", "Financial Services", "Financial Services", "Banks", "Public Sector Bank", "PSU BANK", "NIFTY PSU BANK", 124000, 6.4, 10.5],
  ["PNB", "Punjab National Bank", "Financial Services", "Financial Services", "Banks", "Public Sector Bank", "PSU BANK", "NIFTY PSU BANK", 118000, 7.6, 10.5],
  ["CANBK", "Canara Bank", "Financial Services", "Financial Services", "Banks", "Public Sector Bank", "PSU BANK", "NIFTY PSU BANK", 92000, 5.9, 10.5],
  ["UNIONBANK", "Union Bank of India", "Financial Services", "Financial Services", "Banks", "Public Sector Bank", "PSU BANK", "NIFTY PSU BANK", 96000, 6.2, 10.5],
  ["INDIANB", "Indian Bank", "Financial Services", "Financial Services", "Banks", "Public Sector Bank", "PSU BANK", "NIFTY PSU BANK", 74000, 7.1, 10.5],

  // Fin Services (NBFC + Insurance)
  ["BAJFINANCE", "Bajaj Finance Ltd.", "Financial Services", "Financial Services", "Finance", "Non Banking Financial Company (NBFC)", "NBFC", "NIFTY 50", 525000, 31.2, 24.0],
  ["BAJAJFINSV", "Bajaj Finserv Ltd.", "Financial Services", "Financial Services", "Finance", "Holding Company", "NBFC", "NIFTY 50", 295000, 33.4, 24.0],
  ["SHRIRAMFIN", "Shriram Finance Ltd.", "Financial Services", "Financial Services", "Finance", "Non Banking Financial Company (NBFC)", "NBFC", "NIFTY 50", 122000, 14.5, 24.0],
  ["JIOFIN", "Jio Financial Services Ltd.", "Financial Services", "Financial Services", "Finance", "Non Banking Financial Company (NBFC)", "NBFC", "NIFTY 50", 188000, 96.0, 24.0],
  ["CHOLAFIN", "Cholamandalam Investment & Finance", "Financial Services", "Financial Services", "Finance", "Non Banking Financial Company (NBFC)", "NBFC", "NIFTY 100", 124000, 29.8, 24.0],
  ["PFC", "Power Finance Corporation Ltd.", "Financial Services", "Financial Services", "Finance", "Financial Institution", "NBFC", "NIFTY 100", 138000, 6.8, 24.0],
  ["RECLTD", "REC Ltd.", "Financial Services", "Financial Services", "Finance", "Financial Institution", "NBFC", "NIFTY 100", 125000, 7.9, 24.0],
  ["SBILIFE", "SBI Life Insurance Company Ltd.", "Financial Services", "Financial Services", "Insurance", "Life Insurance", "INSURANCE", "NIFTY 50", 158000, 66.5, 58.0],
  ["HDFCLIFE", "HDFC Life Insurance Company Ltd.", "Financial Services", "Financial Services", "Insurance", "Life Insurance", "INSURANCE", "NIFTY 50", 142000, 78.2, 58.0],
  ["ICICIGI", "ICICI Lombard General Insurance", "Financial Services", "Financial Services", "Insurance", "General Insurance", "INSURANCE", "NIFTY 100", 92000, 38.4, 58.0],
  ["LICI", "Life Insurance Corporation of India", "Financial Services", "Financial Services", "Insurance", "Life Insurance", "INSURANCE", "NIFTY 100", 545000, 12.8, 58.0],

  // Capital Markets
  ["BSE", "BSE Ltd.", "Financial Services", "Financial Services", "Capital Markets", "Exchange and Data Platform", "CAP MKTS", "NIFTY MIDCAP 100", 78000, 62.4, 42.0],
  ["CDSL", "Central Depository Services (India)", "Financial Services", "Financial Services", "Capital Markets", "Depositories, Clearing Houses", "CAP MKTS", "NIFTY MIDCAP 100", 31000, 56.2, 42.0],
  ["MCX", "Multi Commodity Exchange of India", "Financial Services", "Financial Services", "Capital Markets", "Exchange and Data Platform", "CAP MKTS", "NIFTY MIDCAP 100", 30000, 58.0, 42.0],
  ["HDFCAMC", "HDFC Asset Management Company Ltd.", "Financial Services", "Financial Services", "Capital Markets", "Asset Management Company", "CAP MKTS", "NIFTY 100", 88000, 36.8, 42.0],
  ["ANGELONE", "Angel One Ltd.", "Financial Services", "Financial Services", "Capital Markets", "Stockbroking & Allied", "CAP MKTS", "NIFTY MIDCAP 100", 24000, 19.4, 42.0],
  ["CAMS", "Computer Age Management Services", "Financial Services", "Financial Services", "Capital Markets", "Financial Technology (Fintech)", "CAP MKTS", "NIFTY MIDCAP 100", 21000, 44.5, 42.0],

  // IT
  ["TCS", "Tata Consultancy Services Ltd.", "Information Technology", "Information Technology", "IT - Software", "Computers - Software & Consulting", "IT", "NIFTY 50", 1380000, 28.4, 27.5],
  ["INFY", "Infosys Ltd.", "Information Technology", "Information Technology", "IT - Software", "Computers - Software & Consulting", "IT", "NIFTY 50", 720000, 26.2, 27.5],
  ["HCLTECH", "HCL Technologies Ltd.", "Information Technology", "Information Technology", "IT - Software", "Computers - Software & Consulting", "IT", "NIFTY 50", 448000, 25.8, 27.5],
  ["WIPRO", "Wipro Ltd.", "Information Technology", "Information Technology", "IT - Software", "Computers - Software & Consulting", "IT", "NIFTY 50", 292000, 23.1, 27.5],
  ["TECHM", "Tech Mahindra Ltd.", "Information Technology", "Information Technology", "IT - Software", "Computers - Software & Consulting", "IT", "NIFTY 50", 156000, 36.4, 27.5],
  ["LTIM", "LTIMindtree Ltd.", "Information Technology", "Information Technology", "IT - Software", "Computers - Software & Consulting", "IT", "NIFTY IT", 148000, 31.2, 27.5],
  ["PERSISTENT", "Persistent Systems Ltd.", "Information Technology", "Information Technology", "IT - Software", "Computers - Software & Consulting", "IT", "NIFTY IT", 86000, 62.5, 27.5],
  ["COFORGE", "Coforge Ltd.", "Information Technology", "Information Technology", "IT - Software", "Computers - Software & Consulting", "IT", "NIFTY IT", 54000, 54.0, 27.5],

  // Auto
  ["MARUTI", "Maruti Suzuki India Ltd.", "Consumer Discretionary", "Automobile and Auto Components", "Automobiles", "Passenger Cars & Utility Vehicles", "AUTO", "NIFTY 50", 385000, 26.4, 25.0],
  ["M&M", "Mahindra & Mahindra Ltd.", "Consumer Discretionary", "Automobile and Auto Components", "Automobiles", "Passenger Cars & Utility Vehicles", "AUTO", "NIFTY 50", 365000, 28.2, 25.0],
  ["TATAMOTORS", "Tata Motors Ltd.", "Consumer Discretionary", "Automobile and Auto Components", "Automobiles", "Passenger Cars & Utility Vehicles", "AUTO", "NIFTY 50", 268000, 8.9, 25.0],
  ["BAJAJ-AUTO", "Bajaj Auto Ltd.", "Consumer Discretionary", "Automobile and Auto Components", "Automobiles", "2/3 Wheelers", "AUTO", "NIFTY 50", 242000, 29.5, 25.0],
  ["EICHERMOT", "Eicher Motors Ltd.", "Consumer Discretionary", "Automobile and Auto Components", "Automobiles", "2/3 Wheelers", "AUTO", "NIFTY 50", 148000, 32.1, 25.0],
  ["HEROMOTOCO", "Hero MotoCorp Ltd.", "Consumer Discretionary", "Automobile and Auto Components", "Automobiles", "2/3 Wheelers", "AUTO", "NIFTY 50", 86000, 19.6, 25.0],
  ["TVSMOTOR", "TVS Motor Company Ltd.", "Consumer Discretionary", "Automobile and Auto Components", "Automobiles", "2/3 Wheelers", "AUTO", "NIFTY AUTO", 122000, 48.2, 25.0],
  ["MOTHERSON", "Samvardhana Motherson International", "Consumer Discretionary", "Automobile and Auto Components", "Auto Components", "Auto Components & Equipments", "AUTO", "NIFTY AUTO", 98000, 26.8, 25.0],
  ["BHARATFORG", "Bharat Forge Ltd.", "Consumer Discretionary", "Automobile and Auto Components", "Auto Components", "Auto Components & Equipments", "AUTO", "NIFTY AUTO", 58000, 46.5, 25.0],

  // Pharma
  ["SUNPHARMA", "Sun Pharmaceutical Industries Ltd.", "Healthcare", "Healthcare", "Pharmaceuticals & Biotechnology", "Pharmaceuticals", "PHARMA", "NIFTY 50", 425000, 37.5, 34.0],
  ["CIPLA", "Cipla Ltd.", "Healthcare", "Healthcare", "Pharmaceuticals & Biotechnology", "Pharmaceuticals", "PHARMA", "NIFTY 50", 124000, 25.8, 34.0],
  ["DRREDDY", "Dr. Reddy's Laboratories Ltd.", "Healthcare", "Healthcare", "Pharmaceuticals & Biotechnology", "Pharmaceuticals", "PHARMA", "NIFTY 50", 104000, 18.6, 34.0],
  ["DIVISLAB", "Divi's Laboratories Ltd.", "Healthcare", "Healthcare", "Pharmaceuticals & Biotechnology", "Pharmaceuticals", "PHARMA", "NIFTY PHARMA", 156000, 74.2, 34.0],
  ["LUPIN", "Lupin Ltd.", "Healthcare", "Healthcare", "Pharmaceuticals & Biotechnology", "Pharmaceuticals", "PHARMA", "NIFTY PHARMA", 94000, 32.4, 34.0],
  ["AUROPHARMA", "Aurobindo Pharma Ltd.", "Healthcare", "Healthcare", "Pharmaceuticals & Biotechnology", "Pharmaceuticals", "PHARMA", "NIFTY PHARMA", 72000, 20.1, 34.0],
  ["ZYDUSLIFE", "Zydus Lifesciences Ltd.", "Healthcare", "Healthcare", "Pharmaceuticals & Biotechnology", "Pharmaceuticals", "PHARMA", "NIFTY PHARMA", 96000, 21.8, 34.0],
  ["TORNTPHARM", "Torrent Pharmaceuticals Ltd.", "Healthcare", "Healthcare", "Pharmaceuticals & Biotechnology", "Pharmaceuticals", "PHARMA", "NIFTY PHARMA", 112000, 58.4, 34.0],

  // Healthcare (Hospitals & Diagnostics)
  ["APOLLOHOSP", "Apollo Hospitals Enterprise Ltd.", "Healthcare", "Healthcare", "Healthcare Services", "Hospital", "HEALTHCARE", "NIFTY 50", 98000, 72.5, 58.0],
  ["MAXHEALTH", "Max Healthcare Institute Ltd.", "Healthcare", "Healthcare", "Healthcare Services", "Hospital", "HEALTHCARE", "NIFTY HEALTHCARE", 106000, 78.0, 58.0],
  ["FORTIS", "Fortis Healthcare Ltd.", "Healthcare", "Healthcare", "Healthcare Services", "Hospital", "HEALTHCARE", "NIFTY HEALTHCARE", 52000, 64.2, 58.0],
  ["LALPATHLAB", "Dr. Lal PathLabs Ltd.", "Healthcare", "Healthcare", "Healthcare Services", "Healthcare Service Provider", "HEALTHCARE", "NIFTY HEALTHCARE", 24000, 54.5, 58.0],
  ["SYNGENE", "Syngene International Ltd.", "Healthcare", "Healthcare", "Healthcare Services", "Healthcare Research", "HEALTHCARE", "NIFTY HEALTHCARE", 31000, 59.8, 58.0],

  // FMCG
  ["HINDUNILVR", "Hindustan Unilever Ltd.", "Fast Moving Consumer Goods", "Fast Moving Consumer Goods", "Diversified FMCG", "Diversified FMCG", "FMCG", "NIFTY 50", 565000, 54.2, 46.0],
  ["ITC", "ITC Ltd.", "Fast Moving Consumer Goods", "Fast Moving Consumer Goods", "Diversified FMCG", "Diversified FMCG", "FMCG", "NIFTY 50", 535000, 26.4, 46.0],
  ["NESTLEIND", "Nestle India Ltd.", "Fast Moving Consumer Goods", "Fast Moving Consumer Goods", "Food Products", "Packaged Foods", "FMCG", "NIFTY 50", 224000, 71.8, 46.0],
  ["BRITANNIA", "Britannia Industries Ltd.", "Fast Moving Consumer Goods", "Fast Moving Consumer Goods", "Food Products", "Packaged Foods", "FMCG", "NIFTY 50", 122000, 56.4, 46.0],
  ["TATACONSUM", "Tata Consumer Products Ltd.", "Fast Moving Consumer Goods", "Fast Moving Consumer Goods", "Agricultural Food & other Products", "Tea & Coffee", "FMCG", "NIFTY 50", 104000, 78.2, 46.0],
  ["GODREJCP", "Godrej Consumer Products Ltd.", "Fast Moving Consumer Goods", "Fast Moving Consumer Goods", "Personal Products", "Personal Care", "FMCG", "NIFTY FMCG", 118000, 61.5, 46.0],
  ["DABUR", "Dabur India Ltd.", "Fast Moving Consumer Goods", "Fast Moving Consumer Goods", "Personal Products", "Personal Care", "FMCG", "NIFTY FMCG", 92000, 49.4, 46.0],
  ["MARICO", "Marico Ltd.", "Fast Moving Consumer Goods", "Fast Moving Consumer Goods", "Agricultural Food & other Products", "Edible Oil", "FMCG", "NIFTY FMCG", 84000, 52.8, 46.0],
  ["VBL", "Varun Beverages Ltd.", "Fast Moving Consumer Goods", "Fast Moving Consumer Goods", "Beverages", "Other Beverages", "FMCG", "NIFTY 100", 178000, 66.2, 46.0],

  // Metals
  ["TATASTEEL", "Tata Steel Ltd.", "Commodities", "Metals & Mining", "Ferrous Metals", "Iron & Steel", "METAL", "NIFTY 50", 192000, 42.5, 22.0],
  ["JSWSTEEL", "JSW Steel Ltd.", "Commodities", "Metals & Mining", "Ferrous Metals", "Iron & Steel", "METAL", "NIFTY 50", 242000, 38.4, 22.0],
  ["HINDALCO", "Hindalco Industries Ltd.", "Commodities", "Metals & Mining", "Non - Ferrous Metals", "Aluminium", "METAL", "NIFTY 50", 152000, 11.8, 22.0],
  ["VEDL", "Vedanta Ltd.", "Commodities", "Metals & Mining", "Diversified Metals", "Diversified Metals", "METAL", "NIFTY METAL", 176000, 15.2, 22.0],
  ["JINDALSTEL", "Jindal Steel & Power Ltd.", "Commodities", "Metals & Mining", "Ferrous Metals", "Iron & Steel", "METAL", "NIFTY METAL", 96000, 19.4, 22.0],
  ["NMDC", "NMDC Ltd.", "Commodities", "Metals & Mining", "Minerals & Mining", "Industrial Minerals", "METAL", "NIFTY METAL", 62000, 9.6, 22.0],
  ["NATIONALUM", "National Aluminium Company Ltd.", "Commodities", "Metals & Mining", "Non - Ferrous Metals", "Aluminium", "METAL", "NIFTY METAL", 36000, 10.4, 22.0],

  // Cement
  ["ULTRACEMCO", "UltraTech Cement Ltd.", "Commodities", "Construction Materials", "Cement & Cement Products", "Cement & Cement Products", "CEMENT", "NIFTY 50", 338000, 48.2, 41.0],
  ["GRASIM", "Grasim Industries Ltd.", "Commodities", "Construction Materials", "Cement & Cement Products", "Cement & Cement Products", "CEMENT", "NIFTY 50", 178000, 34.5, 41.0],
  ["AMBUJACEM", "Ambuja Cements Ltd.", "Commodities", "Construction Materials", "Cement & Cement Products", "Cement & Cement Products", "CEMENT", "NIFTY 100", 132000, 36.8, 41.0],
  ["SHREECEM", "Shree Cement Ltd.", "Commodities", "Construction Materials", "Cement & Cement Products", "Cement & Cement Products", "CEMENT", "NIFTY 100", 104000, 54.0, 41.0],
  ["ACC", "ACC Ltd.", "Commodities", "Construction Materials", "Cement & Cement Products", "Cement & Cement Products", "CEMENT", "NIFTY MIDCAP 100", 38000, 21.4, 41.0],

  // Infra & Capital Goods
  ["LT", "Larsen & Toubro Ltd.", "Industrials", "Construction", "Construction", "Civil Construction", "CAP GOODS", "NIFTY 50", 485000, 34.2, 36.0],
  ["SIEMENS", "Siemens Ltd.", "Industrials", "Capital Goods", "Electrical Equipment", "Heavy Electrical Equipment", "CAP GOODS", "NIFTY 100", 204000, 74.5, 36.0],
  ["ABB", "ABB India Ltd.", "Industrials", "Capital Goods", "Electrical Equipment", "Heavy Electrical Equipment", "CAP GOODS", "NIFTY 100", 122000, 64.2, 36.0],
  ["CUMMINSIND", "Cummins India Ltd.", "Industrials", "Capital Goods", "Industrial Products", "Compressors, Pumps & Diesel Engines", "CAP GOODS", "NIFTY MIDCAP 100", 88000, 46.5, 36.0],
  ["BHEL", "Bharat Heavy Electricals Ltd.", "Industrials", "Capital Goods", "Electrical Equipment", "Heavy Electrical Equipment", "CAP GOODS", "NIFTY MIDCAP 100", 78000, 92.0, 36.0],
  ["CGPOWER", "CG Power and Industrial Solutions", "Industrials", "Capital Goods", "Electrical Equipment", "Heavy Electrical Equipment", "CAP GOODS", "NIFTY 100", 102000, 95.4, 36.0],
  ["ADANIPORTS", "Adani Ports and Special Economic Zone", "Services", "Construction", "Transport Infrastructure", "Port & Port services", "LOGISTICS", "NIFTY 50", 268000, 26.2, 36.0],

  // Defence
  ["HAL", "Hindustan Aeronautics Ltd.", "Industrials", "Capital Goods", "Aerospace & Defense", "Aerospace & Defense", "DEFENCE", "NIFTY 100", 285000, 33.8, 44.0],
  ["BEL", "Bharat Electronics Ltd.", "Industrials", "Capital Goods", "Aerospace & Defense", "Aerospace & Defense", "DEFENCE", "NIFTY 50", 218000, 42.5, 44.0],
  ["MAZDOCK", "Mazagon Dock Shipbuilders Ltd.", "Industrials", "Capital Goods", "Industrial Manufacturing", "Ship Building & Allied Services", "DEFENCE", "NIFTY MIDCAP 100", 98000, 39.2, 44.0],
  ["BDL", "Bharat Dynamics Ltd.", "Industrials", "Capital Goods", "Aerospace & Defense", "Aerospace & Defense", "DEFENCE", "NIFTY MIDCAP 100", 48000, 68.4, 44.0],
  ["COCHINSHIP", "Cochin Shipyard Ltd.", "Industrials", "Capital Goods", "Industrial Manufacturing", "Ship Building & Allied Services", "DEFENCE", "NIFTY MIDCAP 100", 42000, 52.0, 44.0],
  ["SOLARINDS", "Solar Industries India Ltd.", "Commodities", "Chemicals", "Chemicals & Petrochemicals", "Explosives", "DEFENCE", "NIFTY MIDCAP 100", 96000, 82.4, 44.0],

  // Consumer Durables
  ["TITAN", "Titan Company Ltd.", "Consumer Discretionary", "Consumer Durables", "Consumer Durables", "Gems, Jewellery And Watches", "CONSUMER", "NIFTY 50", 308000, 84.5, 62.0],
  ["ASIANPAINT", "Asian Paints Ltd.", "Consumer Discretionary", "Consumer Durables", "Consumer Durables", "Paints", "CONSUMER", "NIFTY 50", 228000, 52.4, 62.0],
  ["HAVELLS", "Havells India Ltd.", "Consumer Discretionary", "Consumer Durables", "Consumer Durables", "Consumer Electronics", "CONSUMER", "NIFTY 100", 98000, 68.2, 62.0],
  ["DIXON", "Dixon Technologies (India) Ltd.", "Consumer Discretionary", "Consumer Durables", "Consumer Durables", "Consumer Electronics", "CONSUMER", "NIFTY MIDCAP 100", 92000, 118.0, 62.0],
  ["VOLTAS", "Voltas Ltd.", "Consumer Discretionary", "Consumer Durables", "Consumer Durables", "Household Appliances", "CONSUMER", "NIFTY MIDCAP 100", 48000, 62.4, 62.0],
  ["POLYCAB", "Polycab India Ltd.", "Industrials", "Consumer Durables", "Industrial Products", "Cables - Electricals", "CONSUMER", "NIFTY MIDCAP 100", 88000, 44.5, 62.0],
  ["TRENT", "Trent Ltd.", "Consumer Discretionary", "Consumer Durables", "Retailing", "Speciality Retail", "CONSUMER", "NIFTY 50", 198000, 128.0, 62.0],

  // Realty
  ["DLF", "DLF Ltd.", "Consumer Discretionary", "Realty", "Realty", "Residential, Commercial Projects", "REALTY", "NIFTY 100", 184000, 56.4, 48.0],
  ["GODREJPROP", "Godrej Properties Ltd.", "Consumer Discretionary", "Realty", "Realty", "Residential, Commercial Projects", "REALTY", "NIFTY REALTY", 68000, 48.2, 48.0],
  ["MACROTECH", "Macrotech Developers Ltd.", "Consumer Discretionary", "Realty", "Realty", "Residential, Commercial Projects", "REALTY", "NIFTY REALTY", 122000, 49.5, 48.0],
  ["OBEROIRLTY", "Oberoi Realty Ltd.", "Consumer Discretionary", "Realty", "Realty", "Residential, Commercial Projects", "REALTY", "NIFTY REALTY", 64000, 28.4, 48.0],
  ["PRESTIGE", "Prestige Estates Projects Ltd.", "Consumer Discretionary", "Realty", "Realty", "Residential, Commercial Projects", "REALTY", "NIFTY REALTY", 58000, 64.0, 48.0],

  // Chemicals
  ["PIDILITIND", "Pidilite Industries Ltd.", "Commodities", "Chemicals", "Chemicals & Petrochemicals", "Specialty Chemicals", "CHEM", "NIFTY 100", 152000, 74.2, 39.0],
  ["SRF", "SRF Ltd.", "Commodities", "Chemicals", "Chemicals & Petrochemicals", "Specialty Chemicals", "CHEM", "NIFTY MIDCAP 100", 84000, 64.5, 39.0],
  ["PIIND", "PI Industries Ltd.", "Commodities", "Chemicals", "Fertilizers & Agrochemicals", "Pesticides & Agrochemicals", "CHEM", "NIFTY MIDCAP 100", 56000, 32.8, 39.0],
  ["UPL", "UPL Ltd.", "Commodities", "Chemicals", "Fertilizers & Agrochemicals", "Pesticides & Agrochemicals", "CHEM", "NIFTY MIDCAP 100", 48000, 36.2, 39.0],
  ["DEEPAKNTR", "Deepak Nitrite Ltd.", "Commodities", "Chemicals", "Chemicals & Petrochemicals", "Specialty Chemicals", "CHEM", "NIFTY MIDCAP 100", 29000, 38.4, 39.0],
  ["TATACHEM", "Tata Chemicals Ltd.", "Commodities", "Chemicals", "Chemicals & Petrochemicals", "Commodity Chemicals", "CHEM", "NIFTY MIDCAP 100", 24000, 34.1, 39.0],

  // Tourism & Travel
  ["INDIGO", "InterGlobe Aviation Ltd.", "Services", "Services", "Transport Services", "Airline", "LOGISTICS", "NIFTY 100", 198000, 26.8, 42.0],
  ["INDHOTEL", "The Indian Hotels Company Ltd.", "Consumer Discretionary", "Consumer Services", "Leisure Services", "Hotels & Resorts", "CONSUMER", "NIFTY 100", 112000, 68.4, 52.0],
  ["IRCTC", "Indian Railway Catering & Tourism", "Consumer Discretionary", "Consumer Services", "Leisure Services", "Tour, Travel Related Services", "CONSUMER", "NIFTY MIDCAP 100", 62000, 48.2, 52.0],
  ["JUBLFOOD", "Jubilant FoodWorks Ltd.", "Consumer Discretionary", "Consumer Services", "Leisure Services", "Restaurants", "CONSUMER", "NIFTY MIDCAP 100", 44000, 96.5, 52.0],
  ["GMRAIRPORT", "GMR Airports Ltd.", "Services", "Services", "Transport Infrastructure", "Airport & Airport services", "LOGISTICS", "NIFTY MIDCAP 100", 86000, 0, 52.0],

  // Media
  ["ZEEL", "Zee Entertainment Enterprises Ltd.", "Consumer Discretionary", "Media Entertainment & Publication", "Media", "TV Broadcasting & Software", "OTHERS", "NIFTY MEDIA", 12000, 18.4, 28.0],
  ["SUNTV", "Sun TV Network Ltd.", "Consumer Discretionary", "Media Entertainment & Publication", "Media", "TV Broadcasting & Software", "OTHERS", "NIFTY MEDIA", 26000, 14.2, 28.0],
  ["PVRINOX", "PVR INOX Ltd.", "Consumer Discretionary", "Media Entertainment & Publication", "Entertainment", "Film Production, Distribution & Exhibition", "OTHERS", "NIFTY MEDIA", 11000, 0, 28.0],
  ["NETWORK18", "Network18 Media & Investments", "Consumer Discretionary", "Media Entertainment & Publication", "Media", "TV Broadcasting & Software", "OTHERS", "NIFTY MEDIA", 9500, 0, 28.0],

  // Telecom & New-Age
  ["BHARTIARTL", "Bharti Airtel Ltd.", "Telecommunication", "Telecommunication", "Telecom - Services", "Telecom - Cellular & Fixed line services", "TELECOM", "NIFTY 50", 985000, 48.2, 42.0],
  ["INDUSTOWER", "Indus Towers Ltd.", "Telecommunication", "Telecommunication", "Telecom - Services", "Telecom - Infrastructure", "TELECOM", "NIFTY MIDCAP 100", 98000, 13.8, 42.0],
  ["TATACOMM", "Tata Communications Ltd.", "Telecommunication", "Telecommunication", "Telecom - Services", "Telecom - Cellular & Fixed line services", "TELECOM", "NIFTY MIDCAP 100", 48000, 41.2, 42.0],
  ["IDEA", "Vodafone Idea Ltd.", "Telecommunication", "Telecommunication", "Telecom - Services", "Telecom - Cellular & Fixed line services", "TELECOM", "NIFTY MIDCAP 100", 54000, 0, 42.0],
  ["ETERNAL", "Eternal Ltd. (Zomato)", "Consumer Discretionary", "Consumer Services", "Retailing", "E-Retail/ E-Commerce", "NEW-AGE", "NIFTY 50", 218000, 185.0, 75.0],
  ["NAUKRI", "Info Edge (India) Ltd.", "Consumer Discretionary", "Consumer Services", "Retailing", "Internet & Catalogue Retail", "NEW-AGE", "NIFTY 100", 96000, 92.4, 75.0],
  ["PAYTM", "One 97 Communications Ltd.", "Financial Services", "Financial Services", "Financial Technology (Fintech)", "Financial Technology (Fintech)", "NEW-AGE", "NIFTY MIDCAP 100", 54000, 0, 75.0],
  ["POLICYBZR", "PB Fintech Ltd.", "Financial Services", "Financial Services", "Insurance", "Insurance Distributors", "INSURANCE", "NIFTY MIDCAP 100", 72000, 165.0, 58.0],
  ["CONCOR", "Container Corporation of India Ltd.", "Services", "Services", "Transport Services", "Logistics Solution Provider", "LOGISTICS", "NIFTY MIDCAP 100", 46000, 35.4, 32.0],
];

export const STOCK_LIST: StockMeta[] = RAW_STOCKS.map(([sym, name, macro, sector, industry, basic, smSector, index, mcapCr, pe, sector_pe], i) => ({
  sym,
  name,
  macro,
  sector,
  industry,
  basic,
  smSector,
  index,
  mcap: mcapCr * CR,
  pe,
  sector_pe,
  delivery: +(38 + ((i * 17) % 34) + 0.4).toFixed(1),
}));

export const STOCK_MAP: Record<string, StockMeta> = Object.fromEntries(
  STOCK_LIST.map((s) => [s.sym, s])
);

export function membersForSector(sec: SectorDef): string[] {
  return STOCK_LIST.filter((c) => {
    let ok = false;
    if (sec.sector && sec.sector.includes(c.sector)) ok = true;
    if (sec.industry && sec.industry.includes(c.industry)) ok = true;
    if (sec.basic && sec.basic.includes(c.basic)) ok = true;
    if (sec.not_basic && sec.not_basic.includes(c.basic)) ok = false;
    return ok;
  }).map((c) => c.sym);
}

export function sectorForStock(sym: string): SectorDef | undefined {
  return SECTORS.find((sec) => membersForSector(sec).includes(sym));
}

export function getIstDate(now = new Date()): Date {
  // Shift to IST (+5:30) for easy UTC getter usage
  return new Date(now.getTime() + 19800 * 1000);
}

export function marketStatus(now = new Date()): "open" | "pre-open" | "closed" {
  const ist = getIstDate(now);
  const day = ist.getUTCDay(); // 0=Sun, 6=Sat
  if (day === 0 || day === 6) return "closed";
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  if (mins >= 540 && mins < 555) return "pre-open";
  if (mins >= 555 && mins <= 930) return "open";
  return "closed";
}

export function sessionMinute(tsSec: number): number {
  const secOfDay = ((tsSec + 19800) % 86400 + 86400) % 86400;
  return Math.floor(secOfDay / 60) - 555;
}

export function formatIstHm(tsSec: number): string {
  const d = new Date((tsSec + 19800) * 1000);
  const h = String(d.getUTCHours()).padStart(2, "0");
  const m = String(d.getUTCMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

export function istDateStr(tsSec: number): string {
  const d = new Date((tsSec + 19800) * 1000);
  return d.toISOString().slice(0, 10);
}
