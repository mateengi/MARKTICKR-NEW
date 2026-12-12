export const NSE_INDICES: Array<{
  symbol: string;
  chartSymbol: string;
  name: string;
}> = [
  { symbol: "^NSEI", chartSymbol: "NSE:NIFTY", name: "NIFTY 50" },
  { symbol: "^NSEBANK", chartSymbol: "NSE:BANKNIFTY", name: "NIFTY BANK" },
  { symbol: "^CNXIT", chartSymbol: "NSE:CNXIT", name: "NIFTY IT" },
  { symbol: "^CNXAUTO", chartSymbol: "NSE:CNXAUTO", name: "NIFTY AUTO" },
  { symbol: "^CNXPHARMA", chartSymbol: "NSE:CNXPHARMA", name: "NIFTY PHARMA" },
];

export const NSE_STOCKS: Array<{
  yahooSymbol: string;
  symbol: string;
  name: string;
  fallbackSector: string;
}> = [
  { yahooSymbol: "RELIANCE.NS", symbol: "RELIANCE", name: "Reliance Industries", fallbackSector: "Energy" },
  { yahooSymbol: "TCS.NS", symbol: "TCS", name: "Tata Consultancy Services", fallbackSector: "Technology" },
  { yahooSymbol: "HDFCBANK.NS", symbol: "HDFCBANK", name: "HDFC Bank", fallbackSector: "Financial Services" },
  { yahooSymbol: "ICICIBANK.NS", symbol: "ICICIBANK", name: "ICICI Bank", fallbackSector: "Financial Services" },
  { yahooSymbol: "INFY.NS", symbol: "INFY", name: "Infosys", fallbackSector: "Technology" },
  { yahooSymbol: "BHARTIARTL.NS", symbol: "BHARTIARTL", name: "Bharti Airtel", fallbackSector: "Communication Services" },
  { yahooSymbol: "SBIN.NS", symbol: "SBIN", name: "State Bank of India", fallbackSector: "Financial Services" },
  { yahooSymbol: "ITC.NS", symbol: "ITC", name: "ITC Limited", fallbackSector: "Consumer Defensive" },
  { yahooSymbol: "LT.NS", symbol: "LT", name: "Larsen & Toubro", fallbackSector: "Industrials" },
  { yahooSymbol: "HINDUNILVR.NS", symbol: "HINDUNILVR", name: "Hindustan Unilever", fallbackSector: "Consumer Defensive" },
  { yahooSymbol: "BAJFINANCE.NS", symbol: "BAJFINANCE", name: "Bajaj Finance", fallbackSector: "Financial Services" },
  { yahooSymbol: "SUNPHARMA.NS", symbol: "SUNPHARMA", name: "Sun Pharma", fallbackSector: "Healthcare" },
  { yahooSymbol: "MARUTI.NS", symbol: "MARUTI", name: "Maruti Suzuki", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "AXISBANK.NS", symbol: "AXISBANK", name: "Axis Bank", fallbackSector: "Financial Services" },
  { yahooSymbol: "WIPRO.NS", symbol: "WIPRO", name: "Wipro Limited", fallbackSector: "Technology" },
  { yahooSymbol: "TATASTEEL.NS", symbol: "TATASTEEL", name: "Tata Steel", fallbackSector: "Basic Materials" },
  { yahooSymbol: "ONGC.NS", symbol: "ONGC", name: "Oil & Natural Gas Corp", fallbackSector: "Energy" },
  { yahooSymbol: "NTPC.NS", symbol: "NTPC", name: "NTPC Limited", fallbackSector: "Utilities" },
  { yahooSymbol: "M&M.NS", symbol: "M&M", name: "Mahindra & Mahindra", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "HCLTECH.NS", symbol: "HCLTECH", name: "HCL Technologies", fallbackSector: "Technology" },
  { yahooSymbol: "KOTAKBANK.NS", symbol: "KOTAKBANK", name: "Kotak Mahindra Bank", fallbackSector: "Financial Services" },
  { yahooSymbol: "TITAN.NS", symbol: "TITAN", name: "Titan Company", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "ULTRACEMCO.NS", symbol: "ULTRACEMCO", name: "UltraTech Cement", fallbackSector: "Basic Materials" },
  { yahooSymbol: "ASIANPAINT.NS", symbol: "ASIANPAINT", name: "Asian Paints", fallbackSector: "Basic Materials" },
  { yahooSymbol: "POWERGRID.NS", symbol: "POWERGRID", name: "Power Grid Corp", fallbackSector: "Utilities" },
  { yahooSymbol: "BAJAJFINSV.NS", symbol: "BAJAJFINSV", name: "Bajaj Finserv", fallbackSector: "Financial Services" },
  { yahooSymbol: "COALINDIA.NS", symbol: "COALINDIA", name: "Coal India", fallbackSector: "Energy" },
  { yahooSymbol: "ADANIENT.NS", symbol: "ADANIENT", name: "Adani Enterprises", fallbackSector: "Industrials" },
  { yahooSymbol: "ADANIPORTS.NS", symbol: "ADANIPORTS", name: "Adani Ports & SEZ", fallbackSector: "Industrials" },
  { yahooSymbol: "JSWSTEEL.NS", symbol: "JSWSTEEL", name: "JSW Steel", fallbackSector: "Basic Materials" },
  { yahooSymbol: "GRASIM.NS", symbol: "GRASIM", name: "Grasim Industries", fallbackSector: "Basic Materials" },
  { yahooSymbol: "TECHM.NS", symbol: "TECHM", name: "Tech Mahindra", fallbackSector: "Technology" },
  { yahooSymbol: "HINDALCO.NS", symbol: "HINDALCO", name: "Hindalco Industries", fallbackSector: "Basic Materials" },
  { yahooSymbol: "NESTLEIND.NS", symbol: "NESTLEIND", name: "Nestle India", fallbackSector: "Consumer Defensive" },
  { yahooSymbol: "TRENT.NS", symbol: "TRENT", name: "Trent Limited", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "BEL.NS", symbol: "BEL", name: "Bharat Electronics", fallbackSector: "Industrials" },
  { yahooSymbol: "INDIGO.NS", symbol: "INDIGO", name: "InterGlobe Aviation", fallbackSector: "Industrials" },
  { yahooSymbol: "ETERNAL.NS", symbol: "ETERNAL", name: "Eternal Limited", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "JIOFIN.NS", symbol: "JIOFIN", name: "Jio Financial Services", fallbackSector: "Financial Services" },
  { yahooSymbol: "CIPLA.NS", symbol: "CIPLA", name: "Cipla Limited", fallbackSector: "Healthcare" },
  { yahooSymbol: "DRREDDY.NS", symbol: "DRREDDY", name: "Dr. Reddy's Labs", fallbackSector: "Healthcare" },
  { yahooSymbol: "EICHERMOT.NS", symbol: "EICHERMOT", name: "Eicher Motors", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "APOLLOHOSP.NS", symbol: "APOLLOHOSP", name: "Apollo Hospitals", fallbackSector: "Healthcare" },
  { yahooSymbol: "SBILIFE.NS", symbol: "SBILIFE", name: "SBI Life Insurance", fallbackSector: "Financial Services" },
  { yahooSymbol: "HDFCLIFE.NS", symbol: "HDFCLIFE", name: "HDFC Life Insurance", fallbackSector: "Financial Services" },
  { yahooSymbol: "SHRIRAMFIN.NS", symbol: "SHRIRAMFIN", name: "Shriram Finance", fallbackSector: "Financial Services" },
  { yahooSymbol: "TATACONSUM.NS", symbol: "TATACONSUM", name: "Tata Consumer Products", fallbackSector: "Consumer Defensive" },
  { yahooSymbol: "TMPV.NS", symbol: "TMPV", name: "Tata Motors PV", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "BAJAJ-AUTO.NS", symbol: "BAJAJ-AUTO", name: "Bajaj Auto", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "MAXHEALTH.NS", symbol: "MAXHEALTH", name: "Max Healthcare", fallbackSector: "Healthcare" },
];

export const INDIA_ALL_MARKET_SYMBOLS: string[] = [
  ...NSE_INDICES.map((i) => i.symbol),
  ...NSE_STOCKS.map((s) => s.yahooSymbol),
];
