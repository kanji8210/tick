import React, { useState, useMemo, useEffect } from 'react';
import { useQuery, useMutation } from 'urql';
import { useAuth } from '../lib/AuthContext';
import { useResponsive } from '../lib/useResponsive';

/* ─── GraphQL ──────────────────────────────────────────────────────────────── */
const GET_REGIONS = `
  query GetRegions {
    regions(first: 50) {
      nodes { name slug }
    }
  }
`;

const GET_POLICIES = `
  query GetPoliciesForQuote {
    policies(first: 100) {
      nodes {
        id
        databaseId
        title
        excerpt
        policyDescription
        policyBenefits
        policyFeatureTags
        policyCurrency
        defaultExchangeRateValue
        policyInsurerName
        policyInsurerDatabaseId
        agentHasInsurerAgreement
        policyCountries
        policyDayPremiums { from to premium usdPremium exchangeRate }
        policyAgeBands { minAge maxAge type value appliesTo covered }
        regions { nodes { name slug } }
      }
    }
  }
`;

const SUBMIT_SALE = `
  mutation SubmitSale($input: SubmitPolicySaleInput!) {
    submitPolicySale(input: $input) {
      saleId
      policyNumber
      amountPaid
    }
  }
`;

const AGENT_DISPLAY_SETTINGS = `
  query AgentDisplaySettings {
    agentDisplaySettings {
      additionalFeeType
      additionalFeeValue
      receiptIssuerName
      showProcessedByTick
    }
  }
`;

/* ─── Helpers ──────────────────────────────────────────────────────────────── */
const CURRENCY = 'KES';

/** Days between two YYYY-MM-DD strings (inclusive) */
const tripDays = (dep, ret) => {
  if (!dep || !ret) return 0;
  const ms = new Date(ret) - new Date(dep);
  return Math.max(1, Math.round(ms / 86400000) + 1);
};

const fmt = (n) =>
  n === null || n === undefined
    ? '—'
    : `${CURRENCY} ${Number(n).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtUSD = (n) =>
  n === null || n === undefined
    ? '—'
    : `USD ${Number(n).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtRate = (n) =>
  Number(n || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

const getUsdMeta = (bracket, passengers = 1, ageRatio = 1) => {
  if (!bracket) return null;
  const rate = Number(bracket.exchangeRate || 0);
  const usdPerPerson = Number(bracket.usdPremium);
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(usdPerPerson)) return null;
  return {
    rate,
    usdPerPerson,
    usdTotal: usdPerPerson * Number(ageRatio || 1) * Number(passengers || 1),
  };
};

const normalizeBracketWithDefaultRate = (policy, bracket) => {
  if (!bracket) return null;
  const premium = Number(bracket.premium);
  const rate = Number(bracket.exchangeRate || 0);
  const usdPremium = Number(bracket.usdPremium);
  if (Number.isFinite(rate) && rate > 0) {
    return {
      ...bracket,
      premium: Number.isFinite(premium) ? premium : null,
      exchangeRate: rate,
      usdPremium: Number.isFinite(usdPremium) ? usdPremium : premium,
    };
  }

  const currency = String(policy?.policyCurrency || '').toUpperCase();
  const defaultRate = Number(policy?.defaultExchangeRateValue || 0);
  if (currency === 'USD' && Number.isFinite(defaultRate) && defaultRate > 0 && Number.isFinite(premium)) {
    return {
      ...bracket,
      premium: premium * defaultRate,
      usdPremium: Number.isFinite(usdPremium) ? usdPremium : premium,
      exchangeRate: defaultRate,
    };
  }

  return {
    ...bracket,
    premium: Number.isFinite(premium) ? premium : null,
    usdPremium: Number.isFinite(usdPremium) ? usdPremium : null,
    exchangeRate: Number.isFinite(rate) ? rate : 0,
  };
};

const stripHtml = (s) => (s || '').replace(/<[^>]*>/g, ' ').replace(/\s{2,}/g, ' ').trim();

const parseBenefits = (policy) => {
  const html = policy.policyBenefits || '';

  if (/<tr/i.test(html) && /<td/i.test(html)) {
    const rows = [];
    const rowRx = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch;
    while ((rowMatch = rowRx.exec(html)) !== null) {
      const cells = [];
      const cellRx = /<td[^>]*>([\s\S]*?)<\/td>/gi;
      let cellMatch;
      while ((cellMatch = cellRx.exec(rowMatch[1])) !== null) cells.push(stripHtml(cellMatch[1]));
      if (!cells.length) continue;

      const name = (cells[0] || '').trim();
      const limit = (cells[1] || '').trim();
      if (!name) continue;

      const isHeader = /benefit|cover|description/i.test(name) && /limit|amount|sum/i.test(limit || '');
      const isCategoryOnly = !limit && cells.length <= 2;
      if (isHeader || isCategoryOnly) continue;

      rows.push(limit ? `${name}: ${limit}` : name);
      if (rows.length >= 4) break;
    }
    if (rows.length) return rows;
  }

  const plainBenefits = stripHtml(html)
    .split(/\.|;|\n|,/)
    .map(part => part.trim())
    .filter(Boolean)
    .filter(part => part.length > 6 && part.length < 90)
    .slice(0, 4);
  if (plainBenefits.length) return plainBenefits;

  const featureTags = (policy.policyFeatureTags || '')
    .split(',')
    .map(tag => tag.trim())
    .filter(Boolean);

  return featureTags.slice(0, 4);
};

const ageFromDob = (dob) => {
  if (!dob) return null;
  const birth = new Date(dob);
  if (Number.isNaN(birth.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const monthDiff = today.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) age -= 1;
  return age;
};

const isSeniorPolicy = (policy) => {
  if (!policy) return false;
  const title = String(policy.title || '').toLowerCase();
  const tags = String(policy.policyFeatureTags || '').toLowerCase();
  const benefits = String(policy.policyBenefits || '').toLowerCase();
  return title.includes('senior') || tags.includes('senior') || benefits.includes('senior');
};

/* ── Insurer age bands (TICK-07) ──
   Mirrors Maljani_Age_Bands::price_travellers on the server so the price shown is the
   price charged. Bands arrive already filtered to the plan's region, in matching order. */
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const ageOnDate = (dob, onDate) => {
  if (!dob) return null;
  const birth = new Date(dob);
  const on = onDate ? new Date(onDate) : new Date();
  if (Number.isNaN(birth.getTime()) || Number.isNaN(on.getTime()) || birth > on) return null;
  let age = on.getFullYear() - birth.getFullYear();
  const m = on.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && on.getDate() < birth.getDate())) age -= 1;
  return age;
};

const applyAgeBand = (base, band) => {
  if (!band) return base;
  const v = Number(band.value || 0);
  let price;
  if (band.type === 'discount') price = base * (1 - v / 100);
  else if (band.type === 'flat') price = base + v;
  else price = base * (1 + v / 100);
  return Math.max(0, round2(price));
};

/** Returns { perPerson, ageRatio, notCovered: [ages] } for a plan's base per-person price. */
const priceWithAgeBands = (policy, base, dobs, passengers, departure) => {
  const pax = Math.max(1, Number(passengers || 1));
  const bands = policy?.policyAgeBands || [];
  if (base === null || base === undefined || !bands.length) {
    return { perPerson: base, ageRatio: 1, notCovered: [] };
  }
  const saleType = pax > 1 ? 'family' : 'individual';
  const notCovered = [];
  let total = 0;
  for (let i = 0; i < pax; i += 1) {
    const age = ageOnDate(dobs[i], departure);
    const band = age === null ? null : bands.find(b =>
      age >= b.minAge && age <= b.maxAge && (b.appliesTo === 'all' || b.appliesTo === saleType));
    if (band && !band.covered) notCovered.push(age);
    total += band && band.covered ? applyAgeBand(base, band) : base;
  }
  const perPerson = round2(total / pax);
  return { perPerson, ageRatio: base > 0 ? perPerson / base : 1, notCovered };
};

/** Does this policy cover the given destination region slug? */
const coversRegion = (policy, regionSlug) => {
  if (!regionSlug) return true;
  return (policy.regions?.nodes || []).some(r => r.slug === regionSlug);
};

/** Format ISO date string (YYYY-MM-DD) into readable form e.g. Mon, 22 Apr 2026 */
const fmtDateReadable = (iso) => {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString('en-KE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
};

/* ─── Shared field style ───────────────────────────────────────────────────── */
const fieldStyle = {
  display: 'flex', flexDirection: 'column', gap: 6,
};
const labelStyle = {
  fontSize: 11, fontWeight: 700, letterSpacing: '0.08em',
  textTransform: 'uppercase', color: 'var(--gold)',
};
/* fontSize: 16px is required — prevents iOS auto-zoom on input focus (iPhone 11/12+) */
const inputStyle = {
  padding: '12px 14px', borderRadius: 8, border: '1px solid var(--glass-border)',
  background: 'rgba(255,255,255,0.05)', color: '#fff', fontSize: 16,
  fontFamily: 'var(--font-body)', outline: 'none', width: '100%',
  boxSizing: 'border-box', minHeight: 48, colorScheme: 'dark',
};

const DOB_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const BirthDateInput = ({ value, onChange }) => {
  const initialParts = value ? value.split('-') : ['', '', ''];
  const [year, setYear] = useState(initialParts[0] || '');
  const [month, setMonth] = useState(initialParts[1] || '');
  const [day, setDay] = useState(initialParts[2] || '');
  const today = new Date();
  const currentYear = today.getFullYear();
  const currentMonth = today.getMonth() + 1;
  const currentDay = today.getDate();
  const years = Array.from({ length: 121 }, (_, index) => String(currentYear - index));
  const calendarDays = year && month ? new Date(Number(year), Number(month), 0).getDate() : 31;
  const daysInMonth = Number(year) === currentYear && Number(month) === currentMonth
    ? Math.min(calendarDays, currentDay)
    : calendarDays;
  const selectStyle = (enabled) => ({
    ...inputStyle,
    minWidth: 0,
    cursor: enabled ? 'pointer' : 'not-allowed',
    opacity: enabled ? 1 : 0.5,
  });

  const publishDate = (nextYear, nextMonth, nextDay) => {
    if (nextYear && nextMonth && nextDay) {
      onChange(`${nextYear}-${nextMonth}-${nextDay}`);
    } else {
      onChange('');
    }
  };

  const handleYear = (nextYear) => {
    setYear(nextYear);
    const monthIsFuture = Number(nextYear) === currentYear && Number(month) > currentMonth;
    const dayIsFuture = Number(nextYear) === currentYear && Number(month) === currentMonth && Number(day) > currentDay;
    const nextMonth = nextYear && !monthIsFuture ? month : '';
    const nextDay = nextMonth && !dayIsFuture ? day : '';
    setMonth(nextMonth);
    setDay(nextDay);
    publishDate(nextYear, nextMonth, nextDay);
  };

  const handleMonth = (nextMonth) => {
    setMonth(nextMonth);
    const monthDays = nextMonth ? new Date(Number(year), Number(nextMonth), 0).getDate() : 0;
    const maxDay = Number(year) === currentYear && Number(nextMonth) === currentMonth
      ? Math.min(monthDays, currentDay)
      : monthDays;
    const nextDay = Number(day) <= maxDay ? day : '';
    setDay(nextDay);
    publishDate(year, nextMonth, nextDay);
  };

  const handleDay = (nextDay) => {
    setDay(nextDay);
    publishDate(year, month, nextDay);
  };

  return (
    <fieldset style={{ ...fieldStyle, border: 0, padding: 0, margin: 0 }}>
      <legend style={{ ...labelStyle, padding: 0 }}>Date of Birth *</legend>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: year ? 'var(--slate)' : 'var(--gold)', fontSize: 12, fontWeight: 700 }}>
        <span aria-hidden="true" style={{ display: 'grid', placeItems: 'center', width: 22, height: 22, borderRadius: '50%', background: year ? 'rgba(34,197,94,0.14)' : 'rgba(246,166,35,0.15)', flexShrink: 0 }}>
          {value ? '✓' : year ? (month ? '3' : '2') : '1'}
        </span>
        {value
          ? 'Date of birth complete'
          : month
            ? 'Now select the birth day'
            : year
              ? 'Year selected. Now choose the month.'
              : 'Start by selecting the birth year'}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.1fr) minmax(0,1.4fr) minmax(0,0.8fr)', gap: 8 }}>
        <select aria-label="Birth year" value={year} onChange={event => handleYear(event.target.value)} style={selectStyle(true)}>
          <option value="">Year</option>
          {years.map(optionYear => <option key={optionYear} value={optionYear}>{optionYear}</option>)}
        </select>
        <select aria-label="Birth month" value={month} disabled={!year} onChange={event => handleMonth(event.target.value)} style={selectStyle(Boolean(year))}>
          <option value="">Month</option>
          {DOB_MONTHS.map((monthName, index) => {
            const monthValue = String(index + 1).padStart(2, '0');
            const futureMonth = Number(year) === currentYear && index + 1 > currentMonth;
            return <option key={monthName} value={monthValue} disabled={futureMonth}>{monthName}</option>;
          })}
        </select>
        <select aria-label="Birth day" value={day} disabled={!year || !month} onChange={event => handleDay(event.target.value)} style={selectStyle(Boolean(year && month))}>
          <option value="">Day</option>
          {Array.from({ length: daysInMonth }, (_, index) => {
            const dayValue = String(index + 1).padStart(2, '0');
            return <option key={dayValue} value={dayValue}>{index + 1}</option>;
          })}
        </select>
      </div>
      {value && (
        <span role="status" style={{ fontSize: 12, color: 'var(--gold)', fontWeight: 600 }}>
          Date selected: {fmtDateReadable(value)}
        </span>
      )}
    </fieldset>
  );
};

/* ─── Step indicators ─────────────────────────────────────────────────────── */
const STEPS = ['Trip Details', 'Choose Plan', 'Your Info', 'Confirmed'];
const STEPS_AGENT = ['Client Trip', 'Choose Plan', 'Client Info', 'Confirmed'];

const StepBar = ({ step, isAgent, mobile }) => {
  const steps = isAgent ? STEPS_AGENT : STEPS;
  return (
  <div style={{ display: 'flex', alignItems: 'center', gap: 0, marginBottom: 28 }}>
    {steps.map((label, i) => {
      const active  = i + 1 === step;
      const done    = i + 1 < step;
      return (
        <React.Fragment key={i}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, flex: 1, minWidth: 0 }}>
            <div className="quote-step-indicator" data-state={done ? 'done' : active ? 'active' : 'pending'} style={{
              width: 30, height: 30, borderRadius: '50%', display: 'flex', flexShrink: 0,
              alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 800,
              background: done ? 'var(--gold)' : active ? 'var(--indigo)' : 'var(--glass-bg)',
              border: `2px solid ${done || active ? (done ? 'var(--gold)' : 'var(--indigo)') : 'var(--glass-border)'}`,
              color: done || active ? '#fff' : 'var(--slate)',
            }}>
              {done ? '✓' : i + 1}
            </div>
            {/* Hide text labels on very small screens — dots alone are sufficient */}
            {!mobile && (
              <span style={{ fontSize: 10, color: active ? '#fff' : 'var(--slate)', fontWeight: active ? 700 : 400, textAlign: 'center', lineHeight: 1.3, wordBreak: 'break-word', maxWidth: 56 }}>
                {label}
              </span>
            )}
          </div>
          {i < steps.length - 1 && (
            <div style={{ flex: 1, height: 2, background: done ? 'var(--gold)' : 'var(--glass-border)', marginBottom: mobile ? 0 : 20, maxWidth: mobile ? 24 : 40 }} />
          )}
        </React.Fragment>
      );
    })}
  </div>
  );
};

/* ─── Date input with readable confirmation ───────────────────────────────── */
const DateInput = ({ label, value, onChange, min }) => (
  <div style={fieldStyle}>
    <label style={labelStyle}>{label}</label>
    <input
      type="date"
      style={inputStyle}
      min={min}
      value={value}
      onChange={onChange}
    />
    {value && (
      <span style={{ fontSize: 12, color: 'var(--gold)', fontWeight: 600, marginTop: -2, paddingLeft: 2 }}>
        {fmtDateReadable(value)}
      </span>
    )}
  </div>
);

/* ─── Component ───────────────────────────────────────────────────────────── */
const QuoteWizard = ({ initialPolicyId = null, initialSearchData = null, initialStep = 1, onNavigate, onBack }) => {
  const { user, loading: authLoading, role, login, register, error: authError } = useAuth();
  const { mobile, tablet } = useResponsive();
  const isAgent = role === 'agent' || role === 'administrator';
  const [today] = useState(() => new Date().toISOString().split('T')[0]);
  const [nextWeek] = useState(() => new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0]);

  const [step, setStep] = useState(initialStep ?? 1);
  const [form, setForm] = useState({
    originCountry:     'Kenya',
    destinationRegion: initialSearchData?.region || '',
    departure:         initialSearchData?.departure || today,
    returnDate:        initialSearchData?.returnDate || nextWeek,
    passengers:        initialSearchData?.passengers || 1,
    selectedPolicy:    null,
    name:              '',
    email:             '',
    phone:             '',
    dob:               '',
    passport:          '',
    occupation:        '',
    permanentAddress:  '',
    postalAddress:     '',
    travelPurpose:     '',
    doctorDetails:     '',
    dependants:        [],
    agentContactName:  '',
    agentContactDetails: '',
    password:          '',
    acceptTerms:       false,
  });

  const [{ data: regData }] = useQuery({ query: GET_REGIONS });
  const [{ data, fetching, error }] = useQuery({ query: GET_POLICIES });
  const [{ data: agentSettingsData }] = useQuery({
    query: AGENT_DISPLAY_SETTINGS,
    pause: !isAgent || !user,
  });
  const [saleResult, submitSale] = useMutation(SUBMIT_SALE);

  const regions = regData?.regions?.nodes || [];
  const selectedRegionName = regions.find(r => r.slug === form.destinationRegion)?.name || '';

  const [accountCreated, setAccountCreated] = useState(false);
  const [checkoutMode, setCheckoutMode] = useState('guest'); // 'guest' | 'login' | 'register'
  const [regFetching, setRegFetching] = useState(false);

  // Sync initial search data on mount or change
  useEffect(() => {
    // 1. Priority: searchData from props (passed from Hero or Landing)
    if (initialSearchData) {
      setForm(f => ({
        ...f,
        destinationRegion: initialSearchData.region || f.destinationRegion,
        departure:         initialSearchData.departure || f.departure,
        returnDate:        initialSearchData.returnDate || f.returnDate,
        passengers:        initialSearchData.passengers || f.passengers,
      }));
    } 
    // 2. Fallback: check localStorage for a recent search
    else {
      try {
        const last = localStorage.getItem('maljani_last_search');
        if (last) {
          const parsed = JSON.parse(last);
          setForm(f => ({ ...f, ...parsed }));
        }
      } catch(e) { console.error('Last search parse error:', e); }
    }
  }, [initialSearchData]);

  // Persist search data when it changes (only the core search fields)
  useEffect(() => {
    const searchData = {
      destinationRegion:     form.destinationRegion,
      destinationRegionName: selectedRegionName,
      departure:             form.departure,
      returnDate:            form.returnDate,
      passengers:            form.passengers,
    };
    // Only save if at least region or dates are set
    if (searchData.destinationRegion || searchData.departure !== today) {
      localStorage.setItem('maljani_last_search', JSON.stringify(searchData));
    }
  }, [form.destinationRegion, form.departure, form.returnDate, form.passengers, today, selectedRegionName]);

  // Sync initial policy and smart jump
  useEffect(() => {
    if (data?.policies?.nodes && initialPolicyId) {
      const match = data.policies.nodes.find(p => String(p.databaseId) === String(initialPolicyId));
      if (match) {
        setForm(f => ({ ...f, selectedPolicy: match }));
        // If we also had search data, jump straight to the details step
        if (initialSearchData?.departure && initialSearchData?.returnDate) {
          console.log('QuoteWizard: Skipping to Step 3');
          setStep(3);
        }
      }
    }
  }, [data, initialPolicyId, initialSearchData?.departure, initialSearchData?.returnDate]);

  // Auto-fill personal info for logged-in insured users (not agents)
  useEffect(() => {
    if (user && !authLoading && !isAgent) { // Agents enter client details — skip auto-fill
      setForm(f => {
        // Only update fields that are currently empty to avoid overwriting user input
        const next = { ...f };
        let changed = false;
        
        if (!next.name && user.name)   { next.name = user.name; changed = true; }
        if (!next.email && user.email) { next.email = user.email; changed = true; }
        if (!next.phone && user.phone) { next.phone = user.phone; changed = true; }
        
        return changed ? next : f;
      });
    }
  }, [user, authLoading, isAgent, step]); // Re-check when step changes or user data arrives

  // Store only IDs so comparisons are never affected by object reference or type mismatches
  const [showDateEdit, setShowDateEdit] = useState(false);
  const [visiblePlanCount, setVisiblePlanCount] = useState(6);

  const isLoggedIn = !!user;
  const effectiveName = (isAgent ? form.name : user?.name) || form.name;
  const effectiveEmail = (isAgent ? form.email : user?.email) || form.email;
  const accountEmail = isAgent ? form.email : (user?.email || form.email);
  const accountName = isAgent ? form.name : (user?.name || form.name);
  const shouldAskName = isAgent || !isLoggedIn || !effectiveName;
  const shouldAskEmail = isAgent || !isLoggedIn || !effectiveEmail;

  const set = (key, val) => setForm(f => ({ ...f, [key]: val }));
  const setDependant = (index, key, value) => setForm(f => {
    const dependants = [...(f.dependants || [])];
    dependants[index] = { ...(dependants[index] || {}), [key]: value };
    return { ...f, dependants };
  });
  const dependantCount = Math.max(0, Number(form.passengers || 1) - 1);

  const travelerAge = useMemo(() => ageFromDob(form.dob), [form.dob]);
  const requiresSeniorPolicy = travelerAge !== null && travelerAge > 70;

  useEffect(() => {
    if (!requiresSeniorPolicy) return;
    if (form.selectedPolicy && !isSeniorPolicy(form.selectedPolicy)) {
      set('selectedPolicy', null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requiresSeniorPolicy]);

  const getAgentDisplayFee = (baseAmount) => {
    const s = agentSettingsData?.agentDisplaySettings;
    if (!s) return 0;
    const raw = Number(s.additionalFeeValue || 0);
    const value = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    if (value <= 0) return 0;
    if (s.additionalFeeType === 'percent') return (Number(baseAmount || 0) * value) / 100;
    return value;
  };

  const days = tripDays(form.departure, form.returnDate);

  // Every traveller's DOB, in the order the server prices them (insured first).
  const travellerDobs = useMemo(
    () => [form.dob, ...(form.dependants || []).slice(0, dependantCount).map(d => d?.dob)],
    [form.dob, form.dependants, dependantCount]
  );
  const priceFor = (policy, bracket) =>
    priceWithAgeBands(policy, bracket ? bracket.premium : null, travellerDobs, form.passengers, form.departure);

  /* Filter + annotate policies */
  const eligiblePolicies = useMemo(() => {
    if (!data?.policies?.nodes) return [];
    return data.policies.nodes
      .filter(p => coversRegion(p, form.destinationRegion))
      .filter(p => (requiresSeniorPolicy ? isSeniorPolicy(p) : true))
      .map(p => {
        const rawBracket = (p.policyDayPremiums || []).find(b => days >= b.from && days <= b.to) || null;
        const computedBracket = normalizeBracketWithDefaultRate(p, rawBracket);
        const aged = priceFor(p, computedBracket);
        return {
          ...p,
          computedBracket,
          computedPremium: computedBracket ? aged.perPerson : null,
          ageRatio: aged.ageRatio,
          ageNotCovered: aged.notCovered.length > 0,
        };
      })
      .filter(p => !p.ageNotCovered)
      .sort((a, b) => (a.computedPremium ?? Infinity) - (b.computedPremium ?? Infinity));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, form.destinationRegion, days, requiresSeniorPolicy, travellerDobs, form.passengers, form.departure]);

  const visiblePolicies = eligiblePolicies.slice(0, visiblePlanCount);

  const saleData = saleResult.data?.submitPolicySale;
  const saleId = saleData?.saleId;
  const selectedPolicyId = form.selectedPolicy?.databaseId;
  useEffect(() => {
    if (step !== 4) return;
    if (!saleId) {
      setStep(selectedPolicyId ? 3 : 1);
    }
  }, [step, saleId, selectedPolicyId]);

  const handlePurchase = async () => {
    if (isAgent && form.selectedPolicy?.agentHasInsurerAgreement === false) {
      alert(`Your agency does not have a working agreement with ${form.selectedPolicy.policyInsurerName || 'this insurer'}.`);
      setStep(2);
      return;
    }

    if (requiresSeniorPolicy && !isSeniorPolicy(form.selectedPolicy)) {
      alert('Traveller above 70 years must take a Senior policy type. Please select a Senior plan.');
      setStep(2);
      return;
    }

    // 1. If guest, register or login first
    if (!user) {
      if (checkoutMode === 'login') {
        console.log('QuoteWizard: Guest logging in...');
        setRegFetching(true);
        const logRes = await login(form.email, form.password);
        setRegFetching(false);
        if (!logRes.success) return; // Error handled by AuthContext
        console.log('QuoteWizard: Login successful.');
      } else if (checkoutMode === 'register') {
        if (!form.password) {
          alert('Please create a password for your account.');
          return;
        }
        if (!form.acceptTerms) {
          alert('Please accept the terms and conditions.');
          return;
        }

        console.log('QuoteWizard: Guest purchasing. Attempting registration first...');
        setRegFetching(true);
        const reg = await register({
          fullName:    form.name,
          email:       form.email,
          password:    form.password,
          phone:       form.phone,
          accountType: 'insured'
        });
        setRegFetching(false);

        if (!reg.success) {
          // If error is "account exists", maybe suggest switching to login mode
          if (authError?.toLowerCase().includes('already registered')) {
            setCheckoutMode('login');
          }
          return;
        }
        setAccountCreated(true);
        console.log('QuoteWizard: Registration successful. Proceeding to sale...');
      } else {
        if (!form.acceptTerms) {
          alert('Please accept the terms and conditions to continue.');
          return;
        }
        console.log('QuoteWizard: Continuing as guest.');
      }
    }

    // 2. Submit sale
    try {
      const result = await submitSale({
        input: {
          policyId:       parseInt(form.selectedPolicy.databaseId),
          passengers:     form.passengers,
          insuredNames:   effectiveName,
          insuredEmail:   effectiveEmail,
          insuredPhone:   form.phone,
          passportNumber: form.passport,
          insuredDob:     form.dob,
          countryOfOrigin: form.originCountry,
          departure:      form.departure,
          return:         form.returnDate,
          insuredOccupation: form.occupation,
          permanentAddress: form.permanentAddress,
          postalAddress: form.postalAddress,
          travelPurpose: form.travelPurpose,
          doctorDetails: form.doctorDetails,
          dependantsJson: JSON.stringify((form.dependants || []).slice(0, dependantCount)),
          agentContactName: isAgent ? form.agentContactName : '',
          agentContactDetails: isAgent ? form.agentContactDetails : '',
        },
      });
  
      if (result.data?.submitPolicySale?.saleId) {
        setStep(4);
      } else if (result.error) {
        console.error('QuoteWizard: Mutation error:', result.error);
        // Step 3 button already displays saleResult.error.message
      }
    } catch (err) {
      console.error('QuoteWizard: Submission failed catch:', err);
    }
  };

  /* ── Step 1 — Trip Details ── */
  if (step === 1) return (
    <div className="glass-card fade-in" style={{ padding: mobile ? '1.25rem' : '2rem' }}>
      <StepBar step={1} isAgent={isAgent} mobile={mobile} />
      <h3 style={{ fontFamily: 'var(--font-display)', fontSize: mobile ? 20 : 22, fontWeight: 800, marginBottom: 24, textAlign: mobile ? 'center' : undefined }}>
        {isAgent ? "Client's Travel" : 'Your Trip'} <span style={{ color: 'var(--gold)' }}>Details</span>
      </h3>

      <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : '1fr 1fr', gap: 16, marginBottom: 16 }}>
        <div style={fieldStyle}>
          <label style={labelStyle}>Origin Country</label>
          <input style={inputStyle} placeholder="e.g. Kenya"
            value={form.originCountry}
            onChange={e => set('originCountry', e.target.value)} />
        </div>
        <div style={{ ...fieldStyle, gridColumn: '1 / -1' }}>
          <label style={labelStyle}>Destination Region *</label>
          {regions.length === 0 ? (
            <p style={{ color: 'var(--slate)', fontSize: 13 }}>Loading regions…</p>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: mobile ? 'center' : undefined }}>
              {regions.map(r => {
                const active = form.destinationRegion === r.slug;
                return (
                  <button key={r.slug} type="button" className="quote-region-option" data-active={active ? 'true' : 'false'}
                    onClick={() => set('destinationRegion', active ? '' : r.slug)}
                    style={{
                      padding: '8px 18px', borderRadius: 100, fontSize: 13, fontWeight: 700,
                      cursor: 'pointer', border: `2px solid ${active ? 'var(--gold)' : 'var(--glass-border)'}`,
                      background: active ? 'rgba(212,175,55,0.15)' : 'rgba(255,255,255,0.04)',
                      color: active ? 'var(--gold)' : 'rgba(255,255,255,0.75)',
                      transition: 'border-color 0.15s, background 0.15s, color 0.15s',
                    }}>
                    {r.name}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <DateInput
          label="Departure Date"
          value={form.departure}
          min={today}
          onChange={e => {
            const dep = e.target.value;
            set('departure', dep);
            if (form.returnDate && form.returnDate < dep) set('returnDate', dep);
          }}
        />
        <DateInput
          label="Return Date"
          value={form.returnDate}
          min={form.departure || today}
          onChange={e => set('returnDate', e.target.value)}
        />
      </div>

      {/* Trip duration indicator */}
      {days > 0 && (
        <div style={{ padding: '10px 14px', background: 'rgba(49,99,49,0.12)', border: '1px solid rgba(49,99,49,0.3)', borderRadius: 8, fontSize: 13, marginBottom: 16, color: 'rgba(255,255,255,0.8)' }}>
          Trip duration: <strong style={{ color: 'var(--gold)' }}>{days} day{days !== 1 ? 's' : ''}</strong>
          {form.originCountry && selectedRegionName && (
            <> &nbsp;·&nbsp; {form.originCountry} → {selectedRegionName}</>
          )}
        </div>
      )}

      <div style={fieldStyle}>
        <label style={labelStyle}>Number of Travellers</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button
            className="quote-passenger-button"
            type="button"
            aria-label="Remove traveller"
            style={{ ...inputStyle, width: 48, height: 48, padding: 0, textAlign: 'center', cursor: 'pointer', flexShrink: 0, fontSize: 22, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            onClick={() => set('passengers', Math.max(1, form.passengers - 1))}>−</button>
          <span style={{ fontSize: 20, fontWeight: 800, minWidth: 32, textAlign: 'center', color: '#fff' }}>{form.passengers}</span>
          <button
            className="quote-passenger-button"
            type="button"
            aria-label="Add traveller"
            style={{ ...inputStyle, width: 48, height: 48, padding: 0, textAlign: 'center', cursor: 'pointer', flexShrink: 0, fontSize: 22, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
            onClick={() => set('passengers', form.passengers + 1)}>+</button>
          <span style={{ fontSize: 13, color: 'var(--slate)' }}>traveller{form.passengers !== 1 ? 's' : ''}</span>
        </div>
      </div>

      <button
        style={{ marginTop: 24, width: '100%', padding: '14px', borderRadius: 10, background: 'var(--indigo)', border: 'none', color: '#fff', fontSize: 16, fontWeight: 800, cursor: !form.destinationRegion ? 'not-allowed' : 'pointer', opacity: !form.destinationRegion ? 0.5 : 1, letterSpacing: '0.04em', minHeight: 52 }}
        disabled={!form.destinationRegion}
        onClick={() => setStep(2)}>
        View Available Plans →
      </button>
    </div>
  );

  /* ── Step 2 — Choose Plan ── */
  if (step === 2) return (
    <div className="glass-card fade-in" style={{ padding: mobile ? '1.25rem' : '2rem' }}>
      <StepBar step={2} isAgent={isAgent} mobile={mobile} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
        <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 22, fontWeight: 800, margin: 0 }}>
          Available <span style={{ color: 'var(--gold)' }}>Plans</span>
        </h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, textAlign: 'right' }}>
          <div style={{ fontSize: 12, color: 'var(--slate)' }}>
            {selectedRegionName} · {days} day{days !== 1 ? 's' : ''} · {form.passengers} traveller{form.passengers !== 1 ? 's' : ''} · Prices in {CURRENCY}
          </div>
          <button
            type="button"
            onClick={() => setShowDateEdit(v => !v)}
            style={{ alignSelf: 'flex-end', fontSize: 11, fontWeight: 700, color: 'var(--gold)', background: 'rgba(212,175,55,0.1)', border: '1px solid rgba(212,175,55,0.3)', borderRadius: 100, padding: '4px 12px', cursor: 'pointer', letterSpacing: '0.04em' }}>
            {showDateEdit ? '✕ Close' : '✏ Adjust Dates'}
          </button>
        </div>
      </div>

      {/* ── Inline date / traveller editor ── */}
      {showDateEdit && (
        <div style={{ marginBottom: 20, padding: '16px 18px', borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(212,175,55,0.25)' }}>
          <p style={{ margin: '0 0 12px', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--gold)' }}>Adjust Trip Dates</p>
          <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : '1fr 1fr auto', gap: 12, alignItems: 'flex-end' }}>
            <DateInput
              label="Departure"
              value={form.departure}
              min={today}
              onChange={e => {
                const dep = e.target.value;
                set('departure', dep);
                if (form.returnDate < dep) set('returnDate', dep);
              }}
            />
            <DateInput
              label="Return"
              value={form.returnDate}
              min={form.departure || today}
              onChange={e => set('returnDate', e.target.value)}
            />
            <div style={{ paddingBottom: 2, textAlign: 'center', minWidth: 80 }}>
              <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--gold)' }}>{days}</div>
              <div style={{ fontSize: 10, color: 'var(--slate)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>day{days !== 1 ? 's' : ''}</div>
            </div>
          </div>
        </div>
      )}

      {fetching && <p style={{ color: 'var(--slate)', textAlign: 'center', padding: '2rem 0' }}>Loading plans…</p>}
      {error   && <p style={{ color: '#f87171' }}>Error: {error.message}</p>}
      {!fetching && !error && eligiblePolicies.length > 0 && (
        <p style={{ color: 'var(--slate)', fontSize: 12, margin: '0 0 14px' }} aria-live="polite">
          Showing {Math.min(visiblePlanCount, eligiblePolicies.length)} of {eligiblePolicies.length} plans, sorted by lowest price.
        </p>
      )}

      {/* ── Comparison panel ── */}
      {requiresSeniorPolicy && (
        <div style={{
          marginBottom: 16,
          padding: '10px 14px',
          borderRadius: 8,
          background: 'rgba(248,113,113,0.12)',
          border: '1px solid rgba(248,113,113,0.3)',
          fontSize: 12,
          color: '#fecaca',
          fontWeight: 700,
        }}>
          Senior rule applied: traveller age {travelerAge} requires Senior policy type only.
        </div>
      )}

      {!fetching && !error && eligiblePolicies.length === 0 && (
        <div style={{ textAlign: 'center', padding: '2rem 0' }}>
          <p style={{ color: 'var(--slate)', marginBottom: 16 }}>No plans found for <strong>{selectedRegionName}</strong>.</p>
          <button style={{ padding: '9px 20px', borderRadius: 7, border: '1px solid var(--glass-border)', background: 'none', color: '#fff', cursor: 'pointer', fontSize: 13 }}
            onClick={() => setStep(1)}>← Adjust Trip Details</button>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : tablet ? 'repeat(2, minmax(0, 1fr))' : 'repeat(3, minmax(0, 1fr))', gap: mobile ? 12 : 16, alignItems: 'start' }}>
        {visiblePolicies.map(policy => {
          const prem = policy.computedPremium;
          const total = prem !== null ? prem * form.passengers : null;
          const usdMeta = getUsdMeta(policy.computedBracket, form.passengers, policy.ageRatio);
          const selected = form.selectedPolicy?.databaseId === policy.databaseId;
          const canSell = !isAgent || policy.agentHasInsurerAgreement !== false;
          return (
            <div key={policy.id}
              onClick={() => canSell && set('selectedPolicy', policy)}
              style={{
                padding: '16px 18px', borderRadius: 10, cursor: 'pointer', height: '100%',
                border: `2px solid ${selected ? 'var(--gold)' : 'var(--glass-border)'}`,
                background: selected ? 'rgba(212,175,55,0.07)' : 'var(--glass-bg)',
                transition: 'border-color 0.15s, background 0.15s',
              }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, height: '100%' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    {selected && <span style={{ fontSize: 14, color: 'var(--gold)' }}>✓</span>}
                    <strong style={{ fontSize: 15, color: selected ? 'var(--gold)' : '#fff' }}>{policy.title}</strong>
                  </div>
                  {policy.policyInsurerName && (
                    <p style={{ fontSize: 11, color: 'var(--slate)', margin: '0 0 6px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{policy.policyInsurerName}</p>
                  )}
                  {!canSell && (
                    <p style={{ fontSize: 11, fontWeight: 800, color: '#b91c1c', margin: '0 0 7px' }}>No working agreement — viewing only</p>
                  )}
                  <p style={{ fontSize: 12, color: 'var(--slate)', lineHeight: 1.5, margin: 0 }}>
                    {stripHtml(policy.policyDescription || policy.excerpt || '').substring(0, 110)}…
                  </p>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
                  {prem !== null ? (
                    <>
                      <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--gold)' }}>{fmt(total)}</div>
                      <div style={{ fontSize: 10, color: 'var(--slate)' }}>{fmt(prem)} × {form.passengers}</div>
                      {usdMeta && (
                        <div style={{ fontSize: 9, color: 'var(--slate)', maxWidth: 170, textAlign: 'right' }}>
                          {fmtUSD(usdMeta.usdTotal)} @ 1 USD = KES {fmtRate(usdMeta.rate)}
                        </div>
                      )}
                    </>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--slate)' }}>Quote on request</div>
                  )}
                  <button
                    type="button"
                    disabled={!canSell}
                    onClick={e => { e.stopPropagation(); e.preventDefault(); set('selectedPolicy', policy); setStep(3); }}
                    style={{
                      padding: '6px 16px', borderRadius: 100, fontSize: 11, fontWeight: 800, cursor: canSell ? 'pointer' : 'not-allowed',
                      border: 'none',
                      background: 'linear-gradient(135deg, var(--gold), #b8941f)',
                      color: '#0f172a',
                      transition: 'all 0.15s',
                      whiteSpace: 'nowrap', opacity: canSell ? 1 : 0.5,
                    }}>
                    {canSell ? 'Get This →' : 'Unavailable'}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {visiblePlanCount < eligiblePolicies.length && (
        <button
          type="button"
          className="btn btn--ghost"
          style={{ width: '100%', justifyContent: 'center', marginTop: 16, minHeight: 48 }}
          onClick={() => setVisiblePlanCount(count => count + 6)}>
          Show 6 More Plans
        </button>
      )}

      <div className="responsive-action-grid" style={{ gap: 12, marginTop: 20 }}>
        <button style={{ padding: '11px', borderRadius: 8, border: '1px solid var(--glass-border)', background: 'none', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 700 }}
          onClick={() => setStep(1)}>← Back</button>
        <button style={{ padding: '11px', borderRadius: 8, border: 'none', background: form.selectedPolicy ? 'var(--indigo)' : 'var(--glass-bg)', color: '#fff', cursor: form.selectedPolicy ? 'pointer' : 'not-allowed', opacity: form.selectedPolicy ? 1 : 0.5, fontSize: 13, fontWeight: 800 }}
          disabled={!form.selectedPolicy}
          onClick={() => setStep(3)}>Continue →</button>
      </div>
    </div>
  );

  /* ── Step 3 — Personal Details ── */
  if (step === 3) {
    if (initialPolicyId && !form.selectedPolicy && fetching) {
      return (
        <div className="glass-card fade-in" style={{ padding: mobile ? '2rem 1.25rem' : '3rem 2rem', textAlign: 'center' }} aria-live="polite">
          <StepBar step={3} isAgent={isAgent} mobile={mobile} />
          <div style={{ width: 36, height: 36, margin: '0 auto 16px', border: '3px solid var(--glass-border)', borderTopColor: 'var(--indigo)', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} aria-hidden="true" />
          <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 20, fontWeight: 800, marginBottom: 8 }}>Preparing your application</h3>
          <p style={{ color: 'var(--slate)', fontSize: 13, margin: 0 }}>Loading the selected plan and confirming your premium...</p>
        </div>
      );
    }

    if (!form.selectedPolicy) {
      return (
        <div className="glass-card fade-in" style={{ padding: mobile ? '2rem 1.25rem' : '3rem 2rem', textAlign: 'center' }} role="alert">
          <StepBar step={2} isAgent={isAgent} mobile={mobile} />
          <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 20, fontWeight: 800, marginBottom: 8 }}>We could not load that plan</h3>
          <p style={{ color: 'var(--slate)', fontSize: 13, margin: '0 0 20px' }}>Return to the available plans and choose another option.</p>
          <button className="btn btn--primary" onClick={() => setStep(2)}>View Available Plans</button>
        </div>
      );
    }

    const selectedRawBracket = (form.selectedPolicy?.policyDayPremiums || []).find(b => days >= b.from && days <= b.to) || null;
    const selectedBracket = normalizeBracketWithDefaultRate(form.selectedPolicy, selectedRawBracket);
    const selectedAged = priceFor(form.selectedPolicy, selectedBracket);
    const prem  = selectedBracket ? selectedAged.perPerson : null;
    const total = prem !== null ? round2(prem * form.passengers) : null;
    const usdMeta = getUsdMeta(selectedBracket, form.passengers, selectedAged.ageRatio);
    const seniorPolicyValid = !requiresSeniorPolicy || isSeniorPolicy(form.selectedPolicy);
    const agentDisplayFee = isAgent && total !== null ? getAgentDisplayFee(total) : 0;
    const clientFacingTotal = total !== null ? total + agentDisplayFee : null;
    const agentFeeType = agentSettingsData?.agentDisplaySettings?.additionalFeeType || 'fixed';
    const agentFeeValue = Number(agentSettingsData?.agentDisplaySettings?.additionalFeeValue || 0);
    const agentFeeLabel = agentFeeType === 'percent'
      ? `${agentFeeValue}%`
      : fmt(agentFeeValue);
    const hasRequiredDetails = Boolean(
      form.destinationRegion
      && form.departure
      && form.returnDate
      && effectiveName?.trim()
      && effectiveEmail?.trim()
      && form.phone.trim()
      && form.dob
      && form.passport.trim()
      && form.occupation.trim()
      && form.permanentAddress.trim()
      && form.postalAddress.trim()
      && form.travelPurpose.trim()
      && form.doctorDetails.trim()
      && (isAgent ? form.agentContactName.trim() && form.agentContactDetails.trim() : true)
      && (form.dependants || []).slice(0, dependantCount).length === dependantCount
      && (form.dependants || []).slice(0, dependantCount).every(
        dependant => dependant?.fullName?.trim() && dependant?.dob && dependant?.passport?.trim()
      )
    );
    const checkoutReady = Boolean(
      user || (
        checkoutMode === 'login'
          ? form.password
          : form.acceptTerms && (checkoutMode !== 'register' || form.password)
      )
    );
    const canSubmit = hasRequiredDetails && checkoutReady && seniorPolicyValid && !saleResult.fetching && !regFetching;
    return (
      <div className="glass-card fade-in" style={{ padding: mobile ? '1.25rem' : '2rem' }}>
        <StepBar step={3} isAgent={isAgent} mobile={mobile} />
        <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 22, fontWeight: 800, marginBottom: 6 }}>
          {isAgent ? 'Client' : 'Your'} <span style={{ color: 'var(--gold)' }}>Details</span>
        </h3>

        {/* Summary strip — editable dates */}
        <div style={{ padding: '14px 16px', background: 'rgba(212,175,55,0.08)', border: '1px solid rgba(212,175,55,0.25)', borderRadius: 8, marginBottom: 22 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 6 }}>
            <strong style={{ fontSize: 14 }}>{form.selectedPolicy?.title}</strong>
            {total !== null && (
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontWeight: 800, color: 'var(--gold)', fontSize: 15 }}>{fmt(total)}</div>
                {usdMeta && (
                  <div style={{ fontSize: 9, color: 'var(--slate)', marginTop: 2 }}>
                    {fmtUSD(usdMeta.usdTotal)} @ 1 USD = KES {fmtRate(usdMeta.rate)}
                  </div>
                )}
                {isAgent && agentDisplayFee > 0 && (
                  <div style={{ fontSize: 11, color: '#93c5fd', marginTop: 2 }}>
                    Client-facing: {fmt(clientFacingTotal)}
                  </div>
                )}
              </div>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : '1fr 1fr auto', gap: 10, alignItems: 'flex-end' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <label style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'rgba(255,255,255,0.5)' }}>Departure</label>
              <input
                type="date"
                min={today}
                value={form.departure}
                style={{ padding: '7px 10px', borderRadius: 7, border: '1px solid var(--glass-border)', background: 'rgba(255,255,255,0.06)', color: '#fff', fontSize: 12, fontFamily: 'var(--font-body)', outline: 'none', width: '100%', boxSizing: 'border-box' }}
                onChange={e => {
                  const dep = e.target.value;
                  set('departure', dep);
                  if (form.returnDate < dep) set('returnDate', dep);
                }}
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <label style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'rgba(255,255,255,0.5)' }}>Return</label>
              <input
                type="date"
                min={form.departure}
                value={form.returnDate}
                style={{ padding: '7px 10px', borderRadius: 7, border: '1px solid var(--glass-border)', background: 'rgba(255,255,255,0.06)', color: '#fff', fontSize: 12, fontFamily: 'var(--font-body)', outline: 'none', width: '100%', boxSizing: 'border-box' }}
                onChange={e => set('returnDate', e.target.value)}
              />
            </div>
            <div style={{ textAlign: 'center', paddingBottom: 2 }}>
              <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--gold)', lineHeight: 1 }}>{days}</div>
              <div style={{ fontSize: 9, color: 'var(--slate)', textTransform: 'uppercase', letterSpacing: '0.07em' }}>day{days !== 1 ? 's' : ''}</div>
            </div>
          </div>
          <div style={{ marginTop: 8, fontSize: 11, color: 'var(--slate)' }}>
            {selectedRegionName} · {form.passengers} traveller{form.passengers !== 1 ? 's' : ''}
          </div>
          {isAgent && agentDisplayFee > 0 && (
            <div style={{
              marginTop: 10,
              padding: '8px 10px',
              borderRadius: 8,
              background: 'rgba(59,130,246,0.12)',
              border: '1px solid rgba(59,130,246,0.25)',
              fontSize: 11,
              lineHeight: 1.45,
              color: 'rgba(255,255,255,0.9)',
            }}>
              Agency display fee: <strong>{fmt(agentDisplayFee)}</strong> ({agentFeeLabel}).
              Client-facing total: <strong>{fmt(clientFacingTotal)}</strong>.
              Official processed total remains <strong>{fmt(total)}</strong>.
            </div>
          )}
        </div>

        {/* Pre-fill notice for logged-in users */}
        {isLoggedIn && !isAgent && (
          <div style={{
            marginBottom: 20,
            padding: '16px 18px',
            background: 'rgba(59,130,246,0.08)',
            border: '1px solid rgba(59,130,246,0.3)',
            borderRadius: 10,
            fontSize: 12,
            color: 'rgba(255,255,255,0.88)',
            lineHeight: 1.6,
          }}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>Account details are locked.</div>
            <div>
              Notifications will be sent to <strong>{accountEmail || 'your account email'}</strong>.
            </div>
            {accountName ? (
              <div style={{ marginTop: 8 }}>
                Policy applicant name on file: <strong>{accountName}</strong>.
              </div>
            ) : (
              <div style={{ marginTop: 8, color: 'rgba(255,255,255,0.75)' }}>
                Your account is missing a name. Please provide the full legal name below.
              </div>
            )}
            {!accountEmail && (
              <div style={{ marginTop: 8, color: 'rgba(255,255,255,0.75)' }}>
                Your account is missing an email address. Please provide one for notifications.
              </div>
            )}
            <div style={{ marginTop: 12, fontSize: 11, color: 'rgba(255,255,255,0.72)' }}>
              If you need to change the email or name on file, update your profile before purchasing.
            </div>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {[
            ...(shouldAskName ? [{ key: 'name', label: 'Full Legal Name *', type: 'text', placeholder: 'As on passport' }] : []),
            ...(shouldAskEmail ? [{ key: 'email', label: 'Email Address *', type: 'email', placeholder: 'you@example.com' }] : []),
            { key: 'phone',      label: 'Mobile Number *',       type: 'tel',   placeholder: '+254 700 000 000' },
            { key: 'dob',        label: 'Date of Birth *',       type: 'date',  placeholder: '' },
            { key: 'passport',   label: 'Passport Number *',     type: 'text',  placeholder: 'As shown on passport' },
            { key: 'occupation', label: 'Occupation *',          type: 'text',  placeholder: 'Your occupation' },
          ].map(({ key, label, type, placeholder }) => (
            key === 'dob' ? (
              <BirthDateInput key={key} value={form.dob} onChange={value => set('dob', value)} />
            ) : (
              <div key={key} style={fieldStyle}>
                <label style={labelStyle}>{label}</label>
                <input
                  type={type}
                  style={inputStyle}
                  placeholder={placeholder}
                  value={form[key]}
                  required
                  onChange={e => set(key, e.target.value)}
                />
              </div>
            )
          ))}

          <div style={fieldStyle}>
            <label style={labelStyle}>Permanent Address *</label>
            <textarea style={{ ...inputStyle, minHeight: 76, resize: 'vertical' }} value={form.permanentAddress}
              onChange={e => set('permanentAddress', e.target.value)} required />
          </div>
          <div style={fieldStyle}>
            <label style={labelStyle}>Postal Address *</label>
            <textarea style={{ ...inputStyle, minHeight: 76, resize: 'vertical' }} value={form.postalAddress}
              onChange={e => set('postalAddress', e.target.value)} required />
          </div>
          <div style={fieldStyle}>
            <label style={labelStyle}>Purpose of Travel *</label>
            <textarea style={{ ...inputStyle, minHeight: 76, resize: 'vertical' }} value={form.travelPurpose}
              onChange={e => set('travelPurpose', e.target.value)} required />
          </div>
          <div style={fieldStyle}>
            <label style={labelStyle}>Doctor Details *</label>
            <textarea style={{ ...inputStyle, minHeight: 76, resize: 'vertical' }}
              placeholder="Doctor's name, phone number, and any relevant details"
              value={form.doctorDetails} onChange={e => set('doctorDetails', e.target.value)} required />
          </div>

          {dependantCount > 0 && (
            <section aria-label="Travelling dependants" style={{
              display: 'flex', flexDirection: 'column', gap: 14, padding: 16,
              border: '1px solid var(--glass-border)', borderRadius: 10,
            }}>
              <h4 style={{ margin: 0, color: 'var(--gold)', fontSize: 13 }}>Travelling Dependants</h4>
              {Array.from({ length: dependantCount }, (_, index) => {
                const dependant = form.dependants?.[index] || {};
                return (
                  <div key={index} style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : 'repeat(3, 1fr)', gap: 12 }}>
                    <div style={fieldStyle}>
                      <label style={labelStyle}>Dependant {index + 1} Full Name *</label>
                      <input style={inputStyle} value={dependant.fullName || ''} required
                        onChange={e => setDependant(index, 'fullName', e.target.value)} />
                    </div>
                    <div style={fieldStyle}>
                      <label style={labelStyle}>Date of Birth *</label>
                      <input type="date" max={today} style={inputStyle} value={dependant.dob || ''} required
                        onChange={e => setDependant(index, 'dob', e.target.value)} />
                    </div>
                    <div style={fieldStyle}>
                      <label style={labelStyle}>Passport Number *</label>
                      <input style={inputStyle} value={dependant.passport || ''} required
                        onChange={e => setDependant(index, 'passport', e.target.value)} />
                    </div>
                  </div>
                );
              })}
            </section>
          )}

          {isAgent && (
            <>
              <div style={fieldStyle}>
                <label style={labelStyle}>Agent Name *</label>
                <input style={inputStyle} value={form.agentContactName} required
                  onChange={e => set('agentContactName', e.target.value)} />
              </div>
              <div style={fieldStyle}>
                <label style={labelStyle}>Agent Contact Details *</label>
                <input style={inputStyle} value={form.agentContactDetails} required
                  placeholder="Phone number and/or email"
                  onChange={e => set('agentContactDetails', e.target.value)} />
              </div>
            </>
          )}

          {requiresSeniorPolicy && (
            <div style={{
              marginTop: -4,
              padding: '10px 12px',
              borderRadius: 8,
              background: 'rgba(248,113,113,0.1)',
              border: '1px solid rgba(248,113,113,0.25)',
              fontSize: 12,
              color: '#fecaca',
              lineHeight: 1.5,
            }}>
              Traveller is above 70 years. Only Senior policy type can be purchased.
            </div>
          )}

          {/* Guest checkout options */}
          {!user && (
            <div style={{ marginTop: 10, padding: '20px', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--glass-border)', borderRadius: 10 }}>
              <div style={{ display: 'flex', gap: 20, marginBottom: 20, borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
                <button 
                  type="button" 
                  onClick={() => setCheckoutMode('guest')}
                  style={{ 
                    padding: '8px 0', border: 'none', background: 'none', cursor: 'pointer',
                    fontSize: 13, fontWeight: 700, color: checkoutMode === 'guest' ? 'var(--gold)' : 'var(--slate)',
                    borderBottom: checkoutMode === 'guest' ? '2px solid var(--gold)' : '2px solid transparent',
                    transition: 'all 0.2s'
                  }}
                >CONTINUE AS GUEST</button>
                <button 
                  type="button" 
                  onClick={() => setCheckoutMode('register')}
                  style={{ 
                    padding: '8px 0', border: 'none', background: 'none', cursor: 'pointer',
                    fontSize: 13, fontWeight: 700, color: checkoutMode === 'register' ? 'var(--gold)' : 'var(--slate)',
                    borderBottom: checkoutMode === 'register' ? '2px solid var(--gold)' : '2px solid transparent',
                    transition: 'all 0.2s'
                  }}
                >CREATE ACCOUNT</button>
                <button 
                  type="button" 
                  onClick={() => setCheckoutMode('login')}
                  style={{ 
                    padding: '8px 0', border: 'none', background: 'none', cursor: 'pointer',
                    fontSize: 13, fontWeight: 700, color: checkoutMode === 'login' ? 'var(--gold)' : 'var(--slate)',
                    borderBottom: checkoutMode === 'login' ? '2px solid var(--gold)' : '2px solid transparent',
                    transition: 'all 0.2s'
                  }}
                >ALREADY REGISTERED</button>
              </div>

              {checkoutMode === 'guest' && (
                <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.82)', lineHeight: 1.6 }}>
                  Continue without creating an account. We will contact you via your email and phone for payment updates, cover edits, and claim guidance.
                </div>
              )}

              {(checkoutMode === 'login' || checkoutMode === 'register') && (
                <div style={fieldStyle}>
                  <label style={labelStyle}>{checkoutMode === 'login' ? 'Account Password' : 'Create Password *'}</label>
                  <input type="password" style={inputStyle} placeholder="••••••••"
                    value={form.password} onChange={e => set('password', e.target.value)} />
                  {checkoutMode === 'register' && <p style={{ fontSize: 10, color: 'var(--slate)', marginTop: 4 }}>Create an account now to pay later, edit your cover, and track claims online.</p>}
                </div>
              )}
              
              {checkoutMode !== 'login' && (
                <div style={{ ...fieldStyle, marginTop: 14 }}>
                  <label style={{ ...labelStyle, display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', textTransform: 'none' }}>
                    <input type="checkbox" checked={form.acceptTerms} onChange={e => set('acceptTerms', e.target.checked)}
                      style={{ width: 18, height: 18, accentColor: 'var(--gold)' }} />
                    <span style={{ fontSize: 12, lineHeight: 1.4 }}>I agree to the <a href="/terms" target="_blank" style={{ color: 'var(--gold)' }}>Terms and Conditions</a> and Privacy Policy.</span>
                  </label>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="responsive-action-grid" style={{ gap: 12, marginTop: 22 }}>
          <button style={{ padding: '11px', borderRadius: 8, border: '1px solid var(--glass-border)', background: 'none', color: 'var(--white)', cursor: 'pointer', fontSize: 13, fontWeight: 700 }}
            onClick={() => initialPolicyId && onBack ? onBack() : setStep(2)}>← Back</button>
          <button
            style={{ padding: '11px', borderRadius: 8, border: 'none', background: 'var(--gold)', color: '#0a0e27', cursor: canSubmit ? 'pointer' : 'not-allowed', opacity: canSubmit ? 1 : 0.6, fontSize: 13, fontWeight: 800 }}
            disabled={!canSubmit}
            onClick={handlePurchase}>
            {saleResult.fetching || regFetching ? (checkoutMode === 'login' ? 'Signing in...' : checkoutMode === 'register' ? 'Creating account...' : 'Processing…') : 
              user ? `Submit Application ${total !== null ? '— ' + (isAgent && agentDisplayFee > 0 ? `${fmt(total)} (client-facing ${fmt(clientFacingTotal)})` : fmt(total)) : ''}` : 
              (checkoutMode === 'login'
                ? `Login & Submit ${total !== null ? '— ' + (isAgent && agentDisplayFee > 0 ? `${fmt(total)} (client-facing ${fmt(clientFacingTotal)})` : fmt(total)) : ''}`
                : checkoutMode === 'register'
                  ? `Create Account & Submit ${total !== null ? '— ' + (isAgent && agentDisplayFee > 0 ? `${fmt(total)} (client-facing ${fmt(clientFacingTotal)})` : fmt(total)) : ''}`
                  : `Continue Without Account ${total !== null ? '— ' + (isAgent && agentDisplayFee > 0 ? `${fmt(total)} (client-facing ${fmt(clientFacingTotal)})` : fmt(total)) : ''}`)
            }
          </button>
        </div>
        {!canSubmit && seniorPolicyValid && (
          <p style={{ color: 'var(--slate)', fontSize: 12, lineHeight: 1.5, margin: '10px 0 0', textAlign: 'right' }} role="status">
            Complete all required travel and insured-person details, plus the selected checkout option, to continue.
          </p>
        )}
        {saleResult.error && (
          <div style={{ marginTop: 10, padding: 12, background: 'rgba(240,68,68,0.1)', border: '1px solid rgba(240,68,68,0.2)', borderRadius: 8 }}>
            <p style={{ color: '#f87171', fontSize: 13, fontWeight: 700, margin: '0 0 4px' }}>Submission Error</p>
            <p style={{ color: '#fca5a5', fontSize: 12, margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'monospace' }}>
              {saleResult.error.message}
              {saleResult.error.graphQLErrors?.map(e => e.message).join('\n')}
            </p>
          </div>
        )}
        {authError && !user && (
          <div style={{ 
            marginTop: 16, padding: '12px 16px', borderRadius: 8, 
            background: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.3)',
            fontSize: 13, color: '#fca5a5'
          }}>
            <div style={{ fontWeight: 800, marginBottom: 4 }}>
              {authError.toLowerCase().includes('already registered') ? 'Account Exists' : 'Authentication Error'}
            </div>
            <p style={{ margin: 0, opacity: 0.9 }}>
              {authError.toLowerCase().includes('already registered') 
                ? <>The email <strong>{form.email}</strong> is already registered. Please click <strong style={{ color: 'var(--gold)', cursor: 'pointer' }} onClick={() => setCheckoutMode('login')}>Already Registered</strong> above to log in.</>
                : authError
              }
            </p>
          </div>
        )}
        {!saleResult.fetching && !saleResult.error && !saleResult.data?.submitPolicySale?.saleId && saleResult.data && (
          <p style={{ color: '#f87171', fontSize: 12, marginTop: 10 }}>Purchase could not be recorded. Please try again or contact support.</p>
        )}
      </div>
    );
  }

  /* ── Step 4 — Confirmed & 4-Stage Client Roadmap ── */
  if (step === 4) {
    const selectedPolicy = form.selectedPolicy;
    const selectedRawBracket = (selectedPolicy?.policyDayPremiums || []).find(b => days >= b.from && days <= b.to) || null;
    const selectedBracket = normalizeBracketWithDefaultRate(selectedPolicy, selectedRawBracket);
    const prem = selectedBracket ? priceFor(selectedPolicy, selectedBracket).perPerson : null;
    const total = prem !== null ? round2(prem * form.passengers) : null;
    const currency = selectedPolicy?.policyCurrency || CURRENCY;

    const stages = [
      {
        num: 1,
        title: 'Application Received',
        badge: 'Completed',
        desc: 'Travel details & passenger info registered with TIC-Kenya.',
        note: `Ref: #${saleData?.saleId || '—'}`,
        status: 'done',
        icon: '✓'
      },
      {
        num: 2,
        title: 'Underwriter Processing',
        badge: 'In Progress',
        desc: 'Our underwriting team enters your details into the insurer portal.',
        note: 'Avg. turnaround: 1–2 hours',
        status: 'active',
        icon: '⏳'
      },
      {
        num: 3,
        title: 'Receive Protected Policy',
        badge: 'Next Step',
        desc: `A password-protected PDF proof is emailed to ${form.email || 'your email'}.`,
        note: 'Inspect before paying',
        status: 'pending',
        icon: '✉️'
      },
      {
        num: 4,
        title: 'Pay & Unlock Documents',
        badge: 'Final Step',
        desc: 'Pay via M-Pesa to receive your password, Embassy Letter & Certificate.',
        note: 'Embassy-ready instant delivery',
        status: 'pending',
        icon: '🔓'
      }
    ];

    return (
      <div className="glass-card fade-in" style={{ padding: mobile ? '1.5rem 1rem' : '2.5rem 2rem' }}>
        <div style={{ textAlign: 'center', maxWidth: 880, margin: '0 auto' }}>
          
          {/* Top Success Icon */}
          <div style={{
            width: 72,
            height: 72,
            borderRadius: '50%',
            background: 'rgba(34,197,94,0.12)',
            border: '2px solid rgba(34,197,94,0.3)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            margin: '0 auto 18px',
            boxShadow: '0 0 24px rgba(34,197,94,0.18)'
          }}>
            <span style={{ fontSize: 34, color: '#22c55e', lineHeight: 1 }}>✓</span>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 14px', borderRadius: 100, background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.3)', color: '#4ade80', fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 12 }}>
            Step 1 of 4 Completed
          </div>

          <h2 style={{ fontFamily: 'var(--font-display)', fontSize: mobile ? 26 : 34, fontWeight: 800, marginBottom: 10, color: '#fff', letterSpacing: '-0.02em' }}>
            Application <span style={{ color: 'var(--gold)' }}>Registered</span>
          </h2>
          
          <p style={{ color: 'var(--slate)', fontSize: mobile ? 14 : 15, maxWidth: 560, margin: '0 auto 24px', lineHeight: 1.6 }}>
            Your policy request <strong style={{ color: '#fff' }}>#{saleData?.saleId || '—'}</strong> has been logged. 
            Follow the 4-stage roadmap below to see how your policy and embassy documents will be delivered.
          </p>

          {/* Zero Upfront Payment Guarantee Callout */}
          <div style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 14,
            padding: mobile ? '14px 16px' : '16px 22px',
            borderRadius: 14,
            background: 'linear-gradient(135deg, rgba(246,166,35,0.12) 0%, rgba(246,166,35,0.03) 100%)',
            border: '1px solid rgba(246,166,35,0.35)',
            margin: '0 auto 32px',
            textAlign: 'left',
            boxShadow: '0 8px 30px rgba(0,0,0,0.15)'
          }}>
            <div style={{ fontSize: 24, lineHeight: 1, flexShrink: 0, marginTop: 2 }}>🛡️</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 800, color: 'var(--gold)', fontSize: mobile ? 14 : 15, marginBottom: 4, letterSpacing: '-0.01em' }}>
                Zero Upfront Payment Required
              </div>
              <div style={{ color: 'rgba(255,255,255,0.85)', fontSize: mobile ? 12 : 13, lineHeight: 1.6 }}>
                You <strong>do not have to pay anything right now</strong>. Our team will first process your policy with the underwriter and email you an encrypted, password-protected PDF proof. You only pay to unlock your document password, official Embassy Letter, and QR Verification Certificate.
              </div>
            </div>
          </div>

          {/* 4-Stage Visual Roadmap */}
          <div style={{ marginBottom: 32 }}>
            <div style={{ 
              fontSize: 11, 
              fontWeight: 800, 
              color: 'var(--slate)', 
              textTransform: 'uppercase', 
              letterSpacing: '0.1em', 
              textAlign: 'left',
              marginBottom: 14
            }}>
              Your Policy Delivery Roadmap
            </div>

            <div style={{
              display: 'grid',
              gridTemplateColumns: mobile ? '1fr' : 'repeat(4, 1fr)',
              gap: 12,
              textAlign: 'left'
            }}>
              {stages.map((st) => {
                const isDone = st.status === 'done';
                const isActive = st.status === 'active';
                const isPending = st.status === 'pending';

                const cardBorder = isDone 
                  ? 'rgba(34,197,94,0.35)' 
                  : isActive 
                    ? 'rgba(246,166,35,0.5)' 
                    : 'var(--glass-border)';
                const cardBg = isDone 
                  ? 'rgba(34,197,94,0.06)' 
                  : isActive 
                    ? 'rgba(246,166,35,0.08)' 
                    : 'rgba(255,255,255,0.02)';
                const indicatorBg = isDone 
                  ? '#22c55e' 
                  : isActive 
                    ? 'var(--gold)' 
                    : 'rgba(255,255,255,0.08)';
                const indicatorColor = isDone || isActive ? '#000' : 'var(--slate)';

                return (
                  <div 
                    key={st.num}
                    className={isActive ? 'pulse-glow' : undefined}
                    style={{
                      padding: '16px 14px',
                      borderRadius: 14,
                      background: cardBg,
                      border: `1px solid ${cardBorder}`,
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      position: 'relative',
                      overflow: 'hidden'
                    }}
                  >
                    {isActive && (
                      <div style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                        height: 3,
                        background: 'linear-gradient(90deg, transparent, var(--gold), transparent)',
                        animation: 'fadeIn 1.5s infinite alternate'
                      }} />
                    )}

                    <div>
                      {/* Step Header */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                        <div style={{
                          width: 28,
                          height: 28,
                          borderRadius: '50%',
                          background: indicatorBg,
                          color: indicatorColor,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 800,
                          fontSize: 12,
                          flexShrink: 0
                        }}>
                          {isDone ? '✓' : st.num}
                        </div>

                        <span style={{
                          fontSize: 10,
                          fontWeight: 800,
                          textTransform: 'uppercase',
                          letterSpacing: '0.06em',
                          padding: '3px 8px',
                          borderRadius: 6,
                          background: isDone 
                            ? 'rgba(34,197,94,0.18)' 
                            : isActive 
                              ? 'rgba(246,166,35,0.2)' 
                              : 'rgba(255,255,255,0.06)',
                          color: isDone 
                            ? '#4ade80' 
                            : isActive 
                              ? 'var(--gold)' 
                              : 'var(--slate)',
                          border: `1px solid ${isDone ? 'rgba(34,197,94,0.3)' : isActive ? 'rgba(246,166,35,0.4)' : 'rgba(255,255,255,0.1)'}`
                        }}>
                          {st.badge}
                        </span>
                      </div>

                      {/* Title */}
                      <div style={{
                        fontFamily: 'var(--font-display)',
                        fontSize: 14,
                        fontWeight: 800,
                        color: isPending ? 'rgba(255,255,255,0.7)' : '#fff',
                        marginBottom: 6,
                        lineHeight: 1.3
                      }}>
                        {st.title}
                      </div>

                      {/* Description */}
                      <div style={{
                        fontSize: 12,
                        color: 'var(--slate)',
                        lineHeight: 1.45,
                        marginBottom: 12
                      }}>
                        {st.desc}
                      </div>
                    </div>

                    {/* Footer / note */}
                    <div style={{
                      fontSize: 11,
                      fontWeight: 600,
                      paddingTop: 8,
                      borderTop: `1px solid ${cardBorder}`,
                      color: isDone ? '#4ade80' : isActive ? 'var(--gold)' : 'rgba(255,255,255,0.5)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4
                    }}>
                      <span>{st.icon}</span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {st.note}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Application Details Summary Card */}
          <div style={{
            background: 'rgba(255,255,255,0.03)',
            border: '1px solid var(--glass-border)',
            borderRadius: 14,
            padding: '18px 20px',
            marginBottom: 28,
            textAlign: 'left'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
              <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--gold)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                Application Summary
              </div>
              <div style={{ fontSize: 12, color: 'var(--slate)' }}>
                Registered to: <strong style={{ color: '#fff' }}>{form.email}</strong>
              </div>
            </div>

            <div style={{
              display: 'grid',
              gridTemplateColumns: mobile ? '1fr' : 'repeat(3, 1fr)',
              gap: 14,
              fontSize: 12
            }}>
              <div>
                <div style={{ color: 'var(--slate)', marginBottom: 2 }}>Selected Plan</div>
                <div style={{ fontWeight: 700, color: '#fff' }}>{selectedPolicy?.title || 'Selected Plan'}</div>
                <div style={{ fontSize: 11, color: 'var(--gold)', opacity: 0.9 }}>{selectedPolicy?.policyInsurerName || 'Insurer Network'}</div>
              </div>

              <div>
                <div style={{ color: 'var(--slate)', marginBottom: 2 }}>Destination & Trip</div>
                <div style={{ fontWeight: 700, color: '#fff' }}>{selectedRegionName || 'International'}</div>
                <div style={{ fontSize: 11, color: 'var(--slate)' }}>
                  {fmtDateReadable(form.departure)} → {fmtDateReadable(form.returnDate)} ({days} days)
                </div>
              </div>

              <div>
                <div style={{ color: 'var(--slate)', marginBottom: 2 }}>Amount Payable Upon Issuance</div>
                <div style={{ fontWeight: 800, color: '#fff', fontSize: 14 }}>
                  {total !== null ? `${currency} ${fmt(total)}` : 'As per policy schedule'}
                </div>
                <div style={{ fontSize: 11, color: '#4ade80' }}>
                  Payable only after policy inspection
                </div>
              </div>
            </div>
          </div>

          {/* Guest Account Creation Notification if applicable */}
          {accountCreated && (
            <div style={{
              marginBottom: 24,
              padding: '14px 18px',
              background: 'rgba(34,197,94,0.08)',
              border: '1px solid rgba(34,197,94,0.3)',
              borderRadius: 12,
              fontSize: 13,
              textAlign: 'left',
              display: 'flex',
              alignItems: 'center',
              gap: 12
            }}>
              <span style={{ fontSize: 20 }}>🎉</span>
              <div>
                <div style={{ fontWeight: 800, color: '#4ade80', marginBottom: 2 }}>Account Created Successfully</div>
                <div style={{ color: 'rgba(255,255,255,0.85)', lineHeight: 1.4 }}>
                  Your account for <strong>{form.email}</strong> is ready. You can log in at any time to monitor status, track underwriter approval, and pay to release documents.
                </div>
              </div>
            </div>
          )}

          {!user && !accountCreated && (
            <div style={{
              marginBottom: 24,
              padding: '14px 18px',
              background: 'rgba(59,130,246,0.08)',
              border: '1px solid rgba(59,130,246,0.25)',
              borderRadius: 12,
              fontSize: 13,
              textAlign: 'left'
            }}>
              <div style={{ fontWeight: 800, color: '#93c5fd', marginBottom: 2 }}>You Continued as Guest</div>
              <div style={{ color: 'rgba(255,255,255,0.8)', lineHeight: 1.5 }}>
                Our operations team will deliver your password-protected policy to <strong style={{ color: '#fff' }}>{form.email}</strong> and SMS updates to <strong style={{ color: '#fff' }}>{form.phone}</strong>. You can create an account below to track live status anytime.
              </div>
            </div>
          )}

          {/* Action CTAs */}
          <div style={{ display: 'flex', flexDirection: mobile ? 'column' : 'row', gap: 12, justifyContent: 'center', maxWidth: 480, margin: '0 auto 24px' }}>
            <button 
              className="btn btn--primary" 
              style={{ flex: 1, padding: '12px 24px', fontSize: 14 }}
              onClick={() => onNavigate?.(!user && !accountCreated ? 'register' : 'dashboard')}
            >
              {!user && !accountCreated ? 'Create Free Account to Track' : 'View in My Dashboard'}
            </button>
            <button 
              className="btn btn--ghost" 
              style={{ flex: 1, padding: '12px 24px', fontSize: 13 }}
              onClick={() => {
                setStep(1);
                setForm({
                  originCountry: 'Kenya',
                  destinationRegion: '',
                  departure: today,
                  returnDate: nextWeek,
                  passengers: 1,
                  selectedPolicy: null,
                  name: '',
                  email: '',
                  phone: '',
                  dob: '',
                  passport: '',
                  occupation: '',
                  permanentAddress: '',
                  postalAddress: '',
                  travelPurpose: '',
                  doctorDetails: '',
                  dependants: [],
                  agentContactName: '',
                  agentContactDetails: '',
                  password: '',
                  acceptTerms: false
                });
                setCheckoutMode('guest');
                setAccountCreated(false);
                setVisiblePlanCount(6);
              }}
            >
              Get Another Quote
            </button>
          </div>

          {/* Support line */}
          <div style={{ fontSize: 12, color: 'var(--slate)', lineHeight: 1.6 }}>
            Need urgent visa processing or embassy assistance? Contact our 24/7 travel desk at{' '}
            <a href="mailto:info@tick.co.ke" style={{ color: 'var(--gold)', textDecoration: 'none' }}>info@tick.co.ke</a>
            {' '}or call <strong style={{ color: '#fff' }}>+254 700 000 000</strong>.
          </div>

        </div>
      </div>
    );
  }
};

export default QuoteWizard;
