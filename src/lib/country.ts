// Which country a phone number (or a web visitor) is from, and its flag.
//
// Counsellors asked to see at a glance when a lead is outside India: in Live
// Chat, in Contacts and on the lead in LeadSquared. Used on the server and in
// the browser, so it has no imports.
//
// From the CALLING CODE, longest prefix first. Two codes are shared:
//   +1  the US, Canada and the Caribbean. Caribbean islands have their own
//       area codes (listed below); Canada is told apart by area code; the rest
//       is the United States.
//   +7  Russia, and Kazakhstan for +76 / +77.
// A web-chat visitor has no number, so the caller passes the country their
// connection came from instead (countryOfIso).

export interface Country {
  iso: string;     // "US"
  name: string;    // "United States"
  flag: string;    // "🇺🇸"
  /** The exact option in LeadSquared's mx_Country dropdown, or null if it has none. */
  lsq: string | null;
}

const CODES: [string, string][] = [["1", "US"], ["1242", "BS"], ["1246", "BB"], ["1264", "AI"], ["1268", "AG"], ["1284", "VG"], ["1340", "VI"], ["1345", "KY"], ["1441", "BM"], ["1473", "GD"], ["1649", "TC"], ["1658", "JM"], ["1664", "MS"], ["1670", "MP"], ["1671", "GU"], ["1684", "AS"], ["1721", "SX"], ["1758", "LC"], ["1767", "DM"], ["1784", "VC"], ["1787", "PR"], ["1809", "DO"], ["1829", "DO"], ["1849", "DO"], ["1868", "TT"], ["1869", "KN"], ["1876", "JM"], ["1939", "PR"], ["20", "EG"], ["211", "SS"], ["212", "MA"], ["213", "DZ"], ["216", "TN"], ["218", "LY"], ["220", "GM"], ["221", "SN"], ["222", "MR"], ["223", "ML"], ["224", "GN"], ["225", "CI"], ["226", "BF"], ["227", "NE"], ["228", "TG"], ["229", "BJ"], ["230", "MU"], ["231", "LR"], ["232", "SL"], ["233", "GH"], ["234", "NG"], ["235", "TD"], ["236", "CF"], ["237", "CM"], ["238", "CV"], ["239", "ST"], ["240", "GQ"], ["241", "GA"], ["242", "CG"], ["243", "CD"], ["244", "AO"], ["245", "GW"], ["248", "SC"], ["249", "SD"], ["250", "RW"], ["251", "ET"], ["252", "SO"], ["253", "DJ"], ["254", "KE"], ["255", "TZ"], ["256", "UG"], ["257", "BI"], ["258", "MZ"], ["260", "ZM"], ["261", "MG"], ["262", "RE"], ["263", "ZW"], ["264", "NA"], ["265", "MW"], ["266", "LS"], ["267", "BW"], ["268", "SZ"], ["269", "KM"], ["27", "ZA"], ["290", "SH"], ["291", "ER"], ["297", "AW"], ["298", "FO"], ["299", "GL"], ["30", "GR"], ["31", "NL"], ["32", "BE"], ["33", "FR"], ["34", "ES"], ["350", "GI"], ["351", "PT"], ["352", "LU"], ["353", "IE"], ["354", "IS"], ["355", "AL"], ["356", "MT"], ["357", "CY"], ["358", "FI"], ["359", "BG"], ["36", "HU"], ["370", "LT"], ["371", "LV"], ["372", "EE"], ["373", "MD"], ["374", "AM"], ["375", "BY"], ["376", "AD"], ["377", "MC"], ["378", "SM"], ["379", "VA"], ["380", "UA"], ["381", "RS"], ["382", "ME"], ["383", "XK"], ["385", "HR"], ["386", "SI"], ["387", "BA"], ["389", "MK"], ["39", "IT"], ["40", "RO"], ["41", "CH"], ["420", "CZ"], ["421", "SK"], ["423", "LI"], ["43", "AT"], ["44", "GB"], ["45", "DK"], ["46", "SE"], ["47", "NO"], ["48", "PL"], ["49", "DE"], ["500", "FK"], ["501", "BZ"], ["502", "GT"], ["503", "SV"], ["504", "HN"], ["505", "NI"], ["506", "CR"], ["507", "PA"], ["508", "PM"], ["509", "HT"], ["51", "PE"], ["52", "MX"], ["53", "CU"], ["54", "AR"], ["55", "BR"], ["56", "CL"], ["57", "CO"], ["58", "VE"], ["590", "GP"], ["591", "BO"], ["592", "GY"], ["593", "EC"], ["594", "GF"], ["595", "PY"], ["596", "MQ"], ["597", "SR"], ["598", "UY"], ["599", "CW"], ["60", "MY"], ["61", "AU"], ["62", "ID"], ["63", "PH"], ["64", "NZ"], ["65", "SG"], ["66", "TH"], ["670", "TL"], ["672", "NF"], ["673", "BN"], ["674", "NR"], ["675", "PG"], ["676", "TO"], ["677", "SB"], ["678", "VU"], ["679", "FJ"], ["680", "PW"], ["681", "WF"], ["682", "CK"], ["683", "NU"], ["685", "WS"], ["686", "KI"], ["687", "NC"], ["688", "TV"], ["689", "PF"], ["690", "TK"], ["691", "FM"], ["692", "MH"], ["7", "RU"], ["76", "KZ"], ["77", "KZ"], ["81", "JP"], ["82", "KR"], ["84", "VN"], ["850", "KP"], ["852", "HK"], ["853", "MO"], ["855", "KH"], ["856", "LA"], ["86", "CN"], ["880", "BD"], ["886", "TW"], ["90", "TR"], ["91", "IN"], ["92", "PK"], ["93", "AF"], ["94", "LK"], ["95", "MM"], ["960", "MV"], ["961", "LB"], ["962", "JO"], ["963", "SY"], ["964", "IQ"], ["965", "KW"], ["966", "SA"], ["967", "YE"], ["968", "OM"], ["970", "PS"], ["971", "AE"], ["972", "IL"], ["973", "BH"], ["974", "QA"], ["975", "BT"], ["976", "MN"], ["977", "NP"], ["98", "IR"], ["992", "TJ"], ["993", "TM"], ["994", "AZ"], ["995", "GE"], ["996", "KG"], ["998", "UZ"]];
const BY_LENGTH = [...CODES].sort((a, b) => b[0].length - a[0].length);
const CANADA_AREA = new Set("204 226 236 249 250 263 289 306 343 354 365 367 368 382 387 403 416 418 428 431 437 438 450 468 474 506 514 519 548 579 581 584 587 600 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 867 873 879 902 905".split(" "));

/** LeadSquared's own country names, exactly as its dropdown lists them (read 13 Nov 2026). */
export const LSQ_COUNTRIES: readonly string[] = ["Afghanistan", "Albania", "Algeria", "Andorra", "Angola", "Antigua and Barbuda", "Argentina", "Armenia", "Australia", "Austria", "Azerbaijan", "Bahamas, The", "Bahrain", "Bangladesh", "Barbados", "Belarus", "Belgium", "Belize", "Benin", "Bhutan", "Bolivia", "Bosnia and Herzegovina", "Botswana", "Brazil", "Brunei", "Bulgaria", "Burkina Faso", "Burma", "Burundi", "Cambodia", "Cameroon", "Canada", "Cape Verde", "Central African Republic", "Chad", "Chile", "China", "Colombia", "Comoros", "Congo, Democratic Republic of the", "Congo, Republic of the", "Costa Rica", "Cote dIvoire", "Croatia", "Cuba", "Cyprus", "Czech Republic", "Denmark", "Djibouti", "Dominica", "Dominican Republic", "East Timor (see Timor-Leste)", "Ecuador", "Egypt", "El Salvador", "Equatorial Guinea", "Eritrea", "Estonia", "Ethiopia", "Fiji", "Finland", "France", "Gabon", "Gambia, The", "Georgia", "Germany", "Ghana", "Greece", "Grenada", "Guatemala", "Guinea", "Guinea-Bissau", "Guyana", "Haiti", "Holy See", "Honduras", "Hong Kong", "Hungary", "Iceland", "India", "Indonesia", "Iran", "Iraq", "Ireland", "Israel", "Italy", "Jamaica", "Japan", "Jordan", "Kazakhstan", "Kenya", "Kiribati", "Korea, North", "Korea, South", "Kosovo", "Kuwait", "Kyrgyzstan", "Laos", "Latvia", "Lebanon", "Lesotho", "Liberia", "Libya", "Liechtenstein", "Lithuania", "Luxembourg", "Macau", "Macedonia", "Madagascar", "Malawi", "Malaysia", "Maldives", "Mali", "Malta", "Marshall Islands", "Mauritania", "Mauritius", "Mexico", "Micronesia", "Moldova", "Monaco", "Mongolia", "Montenegro", "Morocco", "Mozambique", "Namibia", "Nauru", "Nepal", "Netherlands", "Netherlands Antilles", "New Zealand", "Nicaragua", "Niger", "Nigeria", "North Korea", "Norway", "Oman", "Pakistan", "Palau", "Palestinian Territories", "Panama", "Papua New Guinea", "Paraguay", "Peru", "Philippines", "Poland", "Portugal", "Qatar", "Romania", "Russia", "Rwanda", "Saint Kitts and Nevis", "Saint Lucia", "Saint Vincent and the Grenadines", "Samoa", "San Marino", "Sao Tome and Principe", "Saudi Arabia", "Senegal", "Serbia", "Seychelles", "Sierra Leone", "Singapore", "Slovakia", "Slovenia", "Solomon Islands", "Somalia", "South Africa", "South Korea", "South Sudan", "Spain", "Sri Lanka", "Sudan", "Suriname", "Swaziland", "Sweden", "Switzerland", "Syria", "Taiwan", "Tajikistan", "Tanzania", "Thailand", "Timor-Leste", "Togo", "Tonga", "Trinidad and Tobago", "Tunisia", "Turkey", "Turkmenistan", "Tuvalu", "Uganda", "Ukraine", "United Arab Emirates", "United Kingdom", "United States", "Uruguay", "Uzbekistan", "Vanuatu", "Venezuela", "Vietnam", "Yemen", "Zambia", "Zimbabwe"];
const LSQ_SET = new Set(LSQ_COUNTRIES);
const LSQ_NAME: Record<string, string> = {"BS": "Bahamas, The", "GM": "Gambia, The", "CD": "Congo, Democratic Republic of the", "CG": "Congo, Republic of the", "CI": "Cote dIvoire", "CZ": "Czech Republic", "VA": "Holy See", "KP": "Korea, North", "KR": "South Korea", "MM": "Burma", "MK": "Macedonia", "PS": "Palestinian Territories", "SZ": "Swaziland", "TL": "Timor-Leste", "HK": "Hong Kong", "MO": "Macau", "RU": "Russia", "IR": "Iran", "SY": "Syria", "LA": "Laos", "VN": "Vietnam", "TZ": "Tanzania", "BO": "Bolivia", "VE": "Venezuela", "MD": "Moldova", "BN": "Brunei", "FM": "Micronesia", "CV": "Cape Verde", "TR": "Turkey", "US": "United States", "GB": "United Kingdom", "AE": "United Arab Emirates", "KN": "Saint Kitts and Nevis", "LC": "Saint Lucia", "VC": "Saint Vincent and the Grenadines", "ST": "Sao Tome and Principe", "TW": "Taiwan", "XK": "Kosovo", "CW": "Netherlands Antilles", "SX": "Netherlands Antilles"};

const flagOf = (iso: string): string =>
  /^[A-Z]{2}$/.test(iso) ? String.fromCodePoint(...[...iso].map(c => 0x1f1e6 + c.charCodeAt(0) - 65)) : "";

let names: Intl.DisplayNames | null = null;
function englishName(iso: string): string {
  try { names ??= new Intl.DisplayNames(["en"], { type: "region" }); return names.of(iso) ?? iso; } catch { return iso; }
}

export function countryOfIso(iso: string | null | undefined): Country | null {
  const c = String(iso ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || c === "XX" || c === "T1") return null;
  const name = c === "US" ? "United States" : c === "GB" ? "United Kingdom" : englishName(c);
  const guess = LSQ_NAME[c] ?? name;
  return { iso: c, name, flag: flagOf(c), lsq: LSQ_SET.has(guess) ? guess : null };
}

/**
 * The country of a WhatsApp number (digits with country code, as stored).
 * null for anything that is not a phone number (an Instagram id, a web-chat
 * visitor key) or whose code is unknown.
 */
export function countryOfPhone(phone: string | null | undefined): Country | null {
  const raw = String(phone ?? "").trim();
  if (!raw || /^(web|wa|ig|fb|handle):/i.test(raw)) return null;
  const d = raw.replace(/\D/g, "");
  if (d.length < 10 || d.length > 15) return null;
  // A bare 10-digit number is an Indian mobile typed without 91 (a web chat
  // visitor's "9016048785"); it must not be read as "+90 ..." (Turkey).
  if (d.length === 10 && !raw.startsWith("+") && !raw.startsWith("00")) return null;
  const hit = BY_LENGTH.find(([code]) => d.startsWith(code));
  if (!hit) return null;
  let iso = hit[1];
  if (hit[0] === "1" && CANADA_AREA.has(d.slice(1, 4))) iso = "CA";
  return countryOfIso(iso);
}

/** Outside India: the case worth pointing out to a counsellor. */
export function foreignCountry(phone: string | null | undefined, iso?: string | null): Country | null {
  const c = countryOfPhone(phone) ?? countryOfIso(iso);
  return c && c.iso !== "IN" ? c : null;
}
