import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { useQuery, useMutation, gql } from 'urql';
import { useAuth } from '../lib/AuthContext';
import { useResponsive } from '../lib/useResponsive';
import ProfileEditModal from './ProfileEditModal';
import NotificationPanel from './NotificationPanel';
import PolicyEditModal from './PolicyEditModal';
import AssignClientModal from './AssignClientModal';
import PolicyFulfillmentWorkspace, { getReferenceNumber } from './PolicyFulfillmentWorkspace';

/* ═══════════════════════════════════════════════════════════════════
 *  GRAPHQL
 * ═══════════════════════════════════════════════════════════════════ */

const AGENCY_DASHBOARD = gql`
  query AgencyDashboard {
    agencyDashboard {
      agency { id name contactName contactEmail contactPhone commissionRate status createdAt }
      stats {
        totalPolicies activePolicies pendingPolicies
        totalPremiumVolume totalCommissionEarned pendingCommission disputedCommission
        totalClients conversionRate
      }
      clients { email name phone policiesCount totalPremium lastActivity hasActive }
      monthlyAnalytics { month premium commission policies clients }
      statusDistribution { status count }
      topProducts { policyId policyTitle soldCount totalPremium }
    }
  }
`;

const formatDependants = (dependantsJson) => {
  try {
    const dependants = JSON.parse(dependantsJson || '[]');
    if (!Array.isArray(dependants) || !dependants.length) return '—';
    return dependants.map(({ fullName, dob, passport }) =>
      [fullName, dob, passport].filter(Boolean).join(' · ')
    ).join('; ');
  } catch {
    return '—';
  }
};

const UPDATE_POLICY_STATUS = gql`
  mutation UpdatePolicySaleStatus($saleId: Int!, $status: String!) {
    maljaniUpdatePolicySaleStatus(input: { saleId: $saleId, status: $status }) {
      success
      message
    }
  }
`;

const MY_POLICIES = gql`
  query MyPolicySales {
    myPolicySales {
      id referenceNumber policyId policyTitle policyNumber region premium days
      policyInsurerId policyInsurerName policyInsurerLogo
      policyInsurerPortalUrl policyInsurerPortalUsername policyInsurerPortalNotes
      policyDocumentUrl
      departure returnDate passengers insuredNames insuredEmail insuredPhone
      passportNumber insuredDob nationalId insuredAddress countryOfOrigin
      insuredOccupation permanentAddress postalAddress travelPurpose doctorDetails
      dependantsJson agentContactName agentContactDetails
      amountPaid paymentStatus paymentReference policyStatus createdAt
      workflowStatus agentCommissionAmount agentCommissionStatus
      serviceFeeAmount maljaniCommissionAmount netToInsurer
      insurerPaymentStatus insurerPaymentReference
    }
  }
`;

const MALJANI_INSURERS = gql`
  query MaljaniInsurers {
    maljaniInsurers {
      id
      name
      logoUrl
      website
      portalUrl
      portalUsername
      portalNotes
    }
  }
`;

const UPDATE_INSURER_PORTAL = gql`
  mutation UpdateInsurerPortalConfig($insurerId: Int!, $portalUrl: String, $portalUsername: String, $portalNotes: String) {
    maljaniUpdateInsurerPortal(input: {
      insurerId: $insurerId
      portalUrl: $portalUrl
      portalUsername: $portalUsername
      portalNotes: $portalNotes
    }) {
      success
      message
      insurerId
      portalUrl
      portalUsername
      portalNotes
    }
  }
`;

const AGENT_DISPLAY_SETTINGS = gql`
  query AgentDisplaySettings {
    agentDisplaySettings {
      additionalFeeType
      additionalFeeValue
      receiptIssuerName
      showProcessedByTick
    }
  }
`;

const UPDATE_AGENT_DISPLAY_SETTINGS = gql`
  mutation UpdateAgentDisplaySettings(
    $additionalFeeType: String!
    $additionalFeeValue: Float!
    $receiptIssuerName: String
    $showProcessedByTick: Boolean!
  ) {
    maljaniUpdateAgentDisplaySettings(input: {
      additionalFeeType: $additionalFeeType
      additionalFeeValue: $additionalFeeValue
      receiptIssuerName: $receiptIssuerName
      showProcessedByTick: $showProcessedByTick
    }) {
      success
      message
      additionalFeeType
      additionalFeeValue
      receiptIssuerName
      showProcessedByTick
    }
  }
`;

/* ═══════════════════════════════════════════════════════════════════
 *  HELPERS
 * ═══════════════════════════════════════════════════════════════════ */

const fmtKES  = (n) => `KES ${Number(n || 0).toLocaleString('en-KE')}`;
const fmtDate = (d) => d ? new Date(d).toLocaleDateString('en-KE', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const fmtMonth = (m) => {
  const [y, mo] = (m || '').split('-');
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return months[parseInt(mo, 10) - 1] + ' ' + y;
};

const POLICY_STATUS = {
  active:           { label: 'Active',     color: '#22c55e', bg: 'rgba(34,197,94,0.12)' },
  verification_ready:{ label: 'Verified', color: '#3b82f6', bg: 'rgba(59,130,246,0.12)' },
  approved:         { label: 'Approved',   color: '#f59e0b', bg: 'rgba(245,158,11,0.12)' },
  pending_review:   { label: 'In Review',  color: '#a78bfa', bg: 'rgba(167,139,250,0.12)' },
  submitted_to_insurer: { label: 'With Insurer', color: '#06b6d4', bg: 'rgba(6,182,212,0.12)' },
  unconfirmed:      { label: 'Unpaid',     color: '#94a3b8', bg: 'rgba(148,163,184,0.1)' },
  cancelled:        { label: 'Cancelled',  color: '#f87171', bg: 'rgba(248,113,113,0.1)' },
  archived:         { label: 'Archived',   color: '#64748b', bg: 'rgba(100,116,139,0.1)' },
};
const getPS = (s) => POLICY_STATUS[s] ?? { label: s || 'Unknown', color: '#94a3b8', bg: 'rgba(148,163,184,0.1)' };

const COMM_STATUS = {
  paid:     { label: 'Paid',     color: '#22c55e', bg: 'rgba(34,197,94,0.12)' },
  received: { label: 'Received', color: '#3b82f6', bg: 'rgba(59,130,246,0.12)' },
  unpaid:   { label: 'Unpaid',   color: '#f59e0b', bg: 'rgba(245,158,11,0.12)' },
  disputed: { label: 'Disputed', color: '#f87171', bg: 'rgba(248,113,113,0.12)' },
};
const getComm = (s) => COMM_STATUS[s] ?? COMM_STATUS.unpaid;

const PAY_STATUS = {
  confirmed: { label: 'Paid',    color: '#22c55e' },
  pending:   { label: 'Pending', color: '#f59e0b' },
  failed:    { label: 'Failed',  color: '#f87171' },
};
const getPay = (s) => PAY_STATUS[s] ?? { label: s || '—', color: '#94a3b8' };

/* ═══════════════════════════════════════════════════════════════════
 *  MINI BAR CHART (pure SVG)
 * ═══════════════════════════════════════════════════════════════════ */

const BarChart = ({ data, dataKey, color, height = 140 }) => {
  if (!data || data.length === 0) return null;
  const max = Math.max(...data.map(d => d[dataKey] || 0), 1);
  const barW = Math.max(16, Math.min(40, (300 / data.length) - 4));
  const w = data.length * (barW + 4) + 20;
  return (
    <svg width="100%" viewBox={`0 0 ${w} ${height + 30}`} style={{ overflow: 'visible' }}>
      {data.map((d, i) => {
        const val = d[dataKey] || 0;
        const h = (val / max) * height;
        const x = 10 + i * (barW + 4);
        return (
          <g key={i}>
            <rect x={x} y={height - h} width={barW} height={h} rx={4}
              fill={color} opacity={0.85} />
            <text x={x + barW / 2} y={height + 14} textAnchor="middle"
              fill="var(--text-muted)" fontSize="8" fontFamily="var(--font-body)">
              {(d.month || '').slice(5)}
            </text>
            <title>{fmtMonth(d.month)}: {fmtKES(val)}</title>
          </g>
        );
      })}
    </svg>
  );
};

/* ═══════════════════════════════════════════════════════════════════
 *  DONUT CHART (pure SVG)
 * ═══════════════════════════════════════════════════════════════════ */

const DONUT_COLORS = ['#22c55e','#3b82f6','#f59e0b','#a78bfa','#06b6d4','#f87171','#64748b','#e879f9'];

const DonutChart = ({ data, size = 160 }) => {
  const total = data.reduce((s, d) => s + d.count, 0) || 1;
  const r = size / 2 - 12;
  const cx = size / 2;
  const cy = size / 2;

  // Pre-compute cumulative angles to avoid mutable variable in render
  const slices = data.reduce((acc, d, i) => {
    const pct = d.count / total;
    const angle = pct * 360;
    const startAngle = i === 0 ? -90 : acc[i - 1].endAngle;
    const endAngle = startAngle + angle;
    acc.push({ ...d, pct, angle, startAngle, endAngle, i });
    return acc;
  }, []);

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      {slices.map(({ status, count, pct, angle, startAngle, endAngle, i }) => {
        const largeArc = angle > 180 ? 1 : 0;
        const rad = Math.PI / 180;
        const x1 = cx + r * Math.cos(startAngle * rad);
        const y1 = cy + r * Math.sin(startAngle * rad);
        const x2 = cx + r * Math.cos(endAngle * rad);
        const y2 = cy + r * Math.sin(endAngle * rad);
        const color = DONUT_COLORS[i % DONUT_COLORS.length];
        if (pct < 0.005) return null;
        return (
          <path key={i}
            d={`M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`}
            fill={color} opacity={0.85} stroke="rgba(0,0,0,0.3)" strokeWidth={1}>
            <title>{status}: {count} ({(pct * 100).toFixed(0)}%)</title>
          </path>
        );
      })}
      <circle cx={cx} cy={cy} r={r * 0.55} fill="var(--navy, #0f172a)" />
      <text x={cx} y={cy - 4} textAnchor="middle" fill="white" fontSize="18" fontWeight="800" fontFamily="var(--font-display)">
        {total}
      </text>
      <text x={cx} y={cy + 12} textAnchor="middle" fill="var(--text-muted)" fontSize="8" fontFamily="var(--font-body)">
        POLICIES
      </text>
    </svg>
  );
};

/* ═══════════════════════════════════════════════════════════════════
 *  BADGE COMPONENT
 * ═══════════════════════════════════════════════════════════════════ */

const Badge = ({ label, color, bg }) => (
  <span style={{
    display: 'inline-block', padding: '0.2rem 0.6rem', borderRadius: '6px',
    fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.04em',
    color, background: bg || `${color}18`,
  }}>{label}</span>
);

/* ═══════════════════════════════════════════════════════════════════
 *  TABS
 * ═══════════════════════════════════════════════════════════════════ */

const TABS = [
  { id: 'overview',    label: 'Overview',          icon: '◎' },
  { id: 'clients',     label: 'Clients',           icon: '◉' },
  { id: 'policies',    label: 'Policies',          icon: '◈' },
  { id: 'claims',      label: 'Claims & Refunds',  icon: '⚖' },
  { id: 'commissions', label: 'Commissions',       icon: '◆' },
  { id: 'analytics',   label: 'Analytics',         icon: '◇' },
  { id: 'settings',    label: 'Settings',          icon: '⚙' },
];

/* ═══════════════════════════════════════════════════════════════════
 *  MAIN COMPONENT
 * ═══════════════════════════════════════════════════════════════════ */

/** Extract numeric DB id from a WPGraphQL global id (base64) or plain number */
const toNumericId = (id) => {
  if (/^\d+$/.test(String(id))) return String(id);
  try { return atob(String(id)).split(':').pop(); } catch { return String(id); }
};

const WP_REST_BASE = '/wp-json';
const canPrintCertificate = (sale) => sale?.paymentStatus === 'confirmed';

const readRestError = async (res, fallback) => {
  const raw = await res.text().catch(() => '');
  let message = '';

  try {
    const data = raw ? JSON.parse(raw) : null;
    message = data?.error || data?.message || data?.data?.message || '';
  } catch {
    message = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  }

  console.error(`${fallback}:`, {
    status: res.status,
    statusText: res.statusText,
    body: raw,
  });

  return message || `${fallback} (HTTP ${res.status})`;
};

const AgentDashboard = ({ user, onNavigate }) => {
  const { user: authUser, role } = useAuth();
  const isAdmin = ['administrator', 'maljani_admin', 'maljani_super_admin', 'maljani_editor'].includes(role || authUser?.role);
  const { mobile } = useResponsive();
  const [activeTab, setActiveTab] = useState('overview');
  const [clientSearch, setClientSearch] = useState('');
  const [policyFilter, setPolicyFilter] = useState('all');
  const [commFilter, setCommFilter] = useState('all');
  const [selectedSale, setSelectedSale] = useState(null);
  const [openSplitScreenOnSelect, setOpenSplitScreenOnSelect] = useState(false);
  const [actionLoading, setActionLoading] = useState(null);
  const [showProfileEdit, setShowProfileEdit] = useState(false);
  const [editPolicy, setEditPolicy] = useState(null);
  const [assignPolicy, setAssignPolicy] = useState(null);
  const [clientActions, setClientActions] = useState({}); // { email: 'signalled' | 'archived' }
  const [statusChanging, setStatusChanging] = useState(null); // saleId being updated
  const [statusDraft, setStatusDraft]       = useState({});   // { [saleId]: pendingStatus }
  const [settingsForm, setSettingsForm] = useState({
    additionalFeeType: 'fixed',
    additionalFeeValue: '0',
    receiptIssuerName: '',
    showProcessedByTick: true,
  });
  const [settingsFeedback, setSettingsFeedback] = useState(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // Admin Insurer Portal Configuration state
  const [insurerPortalDrafts, setInsurerPortalDrafts] = useState({});
  const [savingInsurerId, setSavingInsurerId] = useState(null);
  const [insurerPortalMsg, setInsurerPortalMsg] = useState({});

  // Claims & Refunds state
  const [claimsList, setClaimsList] = useState([]);
  const [claimsLoading, setClaimsLoading] = useState(false);
  const [claimsError, setClaimsError] = useState(null);
  const [claimsTypeFilter, setClaimsTypeFilter] = useState('all'); // 'all' | 'claim' | 'refund'
  const [claimsStatusFilter, setClaimsStatusFilter] = useState('all');
  const [claimsSearch, setClaimsSearch] = useState('');
  const [selectedClaim, setSelectedClaim] = useState(null);
  const [claimEditForm, setClaimEditForm] = useState(null);
  const [savingClaim, setSavingClaim] = useState(false);
  const [claimSaveFeedback, setClaimSaveFeedback] = useState(null);

  const [, execUpdateStatus] = useMutation(UPDATE_POLICY_STATUS);
  const [, execUpdateAgentSettings] = useMutation(UPDATE_AGENT_DISPLAY_SETTINGS);
  const [, execUpdateInsurerPortal] = useMutation(UPDATE_INSURER_PORTAL);

  const APP_SECRET = import.meta.env.VITE_APP_SECRET ?? '';
  const restHeaders = () => {
    const h = { 'Accept': 'application/json', 'X-Maljani-App-Secret': APP_SECRET };
    if (authUser?.token) h['Authorization'] = `Bearer ${authUser.token}`;
    return h;
  };

  const handleViewPaymentDocument = async (saleId, documentType) => {
    setActionLoading(`${saleId}-${documentType}`);
    const numId = toNumericId(saleId);
    try {
      const res = await fetch(`${WP_REST_BASE}/maljani/v1/invoice/${numId}?doc_type=${documentType}`, { headers: restHeaders() });
      if (!res.ok) throw new Error(await readRestError(res, `Could not load ${documentType}`));
      const data = await res.json();
      if (data.html) { const w = window.open('', '_blank'); if (w) { w.document.write(data.html); w.document.close(); } }
      else if (data.url) window.open(data.url, '_blank');
      else throw new Error(`No ${documentType} content returned`);
    } catch (e) { alert(`Could not load ${documentType}. ${e.message}`); }
    finally { setActionLoading(null); }
  };

  const handleViewCertificate = async (saleId) => {
    setActionLoading(saleId);
    const numId = toNumericId(saleId);
    try {
      const res = await fetch(`${WP_REST_BASE}/maljani/v1/certificate/${numId}`, { headers: restHeaders() });
      if (!res.ok) throw new Error(await readRestError(res, 'Could not load certificate'));
      const data = await res.json();
      if (data.html) { const w = window.open('', '_blank'); if (w) { w.document.write(data.html); w.document.close(); } }
      else throw new Error('No certificate content returned');
    } catch (e) { alert(`Could not load certificate. ${e.message}`); }
    finally { setActionLoading(null); }
  };

  const openClaimRequest = (sale, externalPolicy = false) => {
    onNavigate?.('claim', null, {
      policySaleId: sale?.id ? String(sale.id) : null,
      policyNumber: sale?.policyNumber || '',
      insurerName: sale?.policyInsurerName || '',
      externalPolicy,
    });
  };

  const openRefundRequest = (sale, externalPolicy = false) => {
    onNavigate?.('refunds', null, {
      policySaleId: sale?.id ? String(sale.id) : null,
      policyNumber: sale?.policyNumber || '',
      insurerName: sale?.policyInsurerName || '',
      externalPolicy,
    });
  };

  /** Change policy status and notify the notification panel instantly */
  const handleUpdateStatus = async (sale) => {
    const newStatus = statusDraft[sale.id];
    if (!newStatus || newStatus === sale.policyStatus) return;
    setStatusChanging(sale.id);
    try {
      const numId = parseInt(toNumericId(sale.id), 10);
      const res = await execUpdateStatus({ saleId: numId, status: newStatus });
      if (res.error) throw new Error(res.error.message.replace(/\[GraphQL\]\s?/g, ''));
      if (res.data?.maljaniUpdatePolicySaleStatus?.success === false)
        throw new Error(res.data.maljaniUpdatePolicySaleStatus.message || 'Update failed');
      /* Refresh policies list */
      polResult.reexecute?.({ requestPolicy: 'network-only' });
      /* Signal NotificationPanel to refetch immediately */
      window.dispatchEvent(new CustomEvent('tick:notif:refresh'));
      /* Update local selectedSale so the badge reflects instantly */
      setSelectedSale(prev => prev?.id === sale.id ? { ...prev, policyStatus: newStatus } : prev);
      setStatusDraft(prev => { const n = { ...prev }; delete n[sale.id]; return n; });
    } catch (e) {
      alert(`Could not update status: ${e.message}`);
    } finally {
      setStatusChanging(null);
    }
  };

  const handleProceedToPayment = async (saleOrId) => {
    const saleObj = typeof saleOrId === 'object' && saleOrId !== null ? saleOrId : null;
    const saleId = saleObj ? saleObj.id : saleOrId;
    setActionLoading(saleId);
    try {
      const payload = {
        saleId: toNumericId(saleId),
        callbackUrl: `${window.location.origin}/payment/return`,
      };
      if (saleObj) {
        payload.referenceNumber = getReferenceNumber(saleObj);
        if (saleObj.policyNumber) payload.policyNumber = saleObj.policyNumber;
      }
      const res = await fetch(`${WP_REST_BASE}/maljani/v1/initiate-payment`, {
        method: 'POST',
        headers: { ...restHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(await readRestError(res, 'Payment initiation failed'));
      const data = await res.json();
      if (data.paymentUrl) window.location.href = data.paymentUrl;
    } catch (e) { alert(e.message || 'Could not start payment.'); }
    finally { setActionLoading(null); }
  };

  const fetchClaims = useCallback(async () => {
    setClaimsLoading(true);
    setClaimsError(null);
    try {
      const res = await fetch(`${WP_REST_BASE}/maljani/v1/admin/claims`, {
        headers: restHeaders()
      });
      if (!res.ok) throw new Error('Could not load claims');
      const data = await res.json();
      setClaimsList(data.claims || []);
    } catch (e) {
      setClaimsError(e.message);
    } finally {
      setClaimsLoading(false);
    }
  }, [authUser?.token]);

  useEffect(() => {
    if (activeTab === 'claims') {
      fetchClaims();
    }
  }, [activeTab, fetchClaims]);

  const handleOpenClaimReview = (c) => {
    setSelectedClaim(c);
    setClaimEditForm({
      status: c.status || 'new',
      feeStatus: c.feeStatus || 'pending',
      adminNotes: c.adminNotes || '',
      paymentReference: c.paymentReference || '',
    });
    setClaimSaveFeedback(null);
  };

  const handleSaveClaimUpdate = async () => {
    if (!selectedClaim || !claimEditForm) return;
    setSavingClaim(true);
    setClaimSaveFeedback(null);
    try {
      const res = await fetch(`${WP_REST_BASE}/maljani/v1/admin/claims/${selectedClaim.id}`, {
        method: 'POST',
        headers: { ...restHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: claimEditForm.status,
          feeStatus: claimEditForm.feeStatus,
          adminNotes: claimEditForm.adminNotes,
          paymentReference: claimEditForm.paymentReference,
        })
      });
      if (!res.ok) throw new Error('Failed to update request');
      setClaimSaveFeedback('✓ Updated successfully');
      fetchClaims();
      setTimeout(() => {
        setSelectedClaim(null);
        setClaimEditForm(null);
        setClaimSaveFeedback(null);
      }, 1000);
    } catch (e) {
      setClaimSaveFeedback('✕ ' + e.message);
    } finally {
      setSavingClaim(false);
    }
  };

  const [dashResult] = useQuery({ query: AGENCY_DASHBOARD, pause: !authUser?.token });
  const [polResult, reexecutePolicies]  = useQuery({ query: MY_POLICIES, pause: !authUser?.token });
  const [settingsResult] = useQuery({ query: AGENT_DISPLAY_SETTINGS, pause: !authUser?.token });
  const [insurersResult, reexecuteInsurers] = useQuery({ query: MALJANI_INSURERS, pause: !authUser?.token });

  const loading = dashResult.fetching || polResult.fetching || settingsResult.fetching;
  const error   = dashResult.error?.message || polResult.error?.message || settingsResult.error?.message || null;

  const dash     = dashResult.data?.agencyDashboard;
  const agency   = dash?.agency;
  const stats    = dash?.stats;
  const clients  = useMemo(() => dash?.clients || [], [dash?.clients]);
  const monthly  = dash?.monthlyAnalytics || [];
  const statusDist = dash?.statusDistribution || [];
  const topProducts = dash?.topProducts || [];
  const policies = useMemo(() => polResult.data?.myPolicySales || [], [polResult.data?.myPolicySales]);
  const agentDisplaySettings = settingsResult.data?.agentDisplaySettings;
  const insurersList = useMemo(() => insurersResult.data?.maljaniInsurers || [], [insurersResult.data?.maljaniInsurers]);

  useEffect(() => {
    if (!insurersList.length) return;
    setInsurerPortalDrafts(prev => {
      const next = { ...prev };
      insurersList.forEach(ins => {
        if (!next[ins.id]) {
          next[ins.id] = {
            portalUrl: ins.portalUrl || '',
            portalUsername: ins.portalUsername || '',
            portalNotes: ins.portalNotes || '',
          };
        }
      });
      return next;
    });
  }, [insurersList]);

  const handleSaveInsurerPortal = async (insurerId) => {
    const draft = insurerPortalDrafts[insurerId] || { portalUrl: '', portalNotes: '' };
    setSavingInsurerId(insurerId);
    setInsurerPortalMsg(prev => ({ ...prev, [insurerId]: null }));
    try {
      const res = await execUpdateInsurerPortal({
        insurerId: parseInt(insurerId, 10),
        portalUrl: (draft.portalUrl || '').trim(),
        portalUsername: (draft.portalUsername || '').trim(),
        portalNotes: (draft.portalNotes || '').trim(),
      });
      if (res.error) throw new Error(res.error.message.replace(/\[GraphQL\]\s?/g, ''));
      const payload = res.data?.maljaniUpdateInsurerPortal;
      if (!payload?.success) throw new Error(payload?.message || 'Could not update insurer portal.');
      setInsurerPortalMsg(prev => ({ ...prev, [insurerId]: { type: 'success', text: 'Saved portal configuration.' } }));
      reexecuteInsurers({ requestPolicy: 'network-only' });
      reexecutePolicies({ requestPolicy: 'network-only' });
    } catch (err) {
      setInsurerPortalMsg(prev => ({ ...prev, [insurerId]: { type: 'error', text: err.message || 'Save failed.' } }));
    } finally {
      setSavingInsurerId(null);
    }
  };

  useEffect(() => {
    if (!agentDisplaySettings) return;
    setSettingsForm({
      additionalFeeType: agentDisplaySettings.additionalFeeType || 'fixed',
      additionalFeeValue: String(agentDisplaySettings.additionalFeeValue ?? 0),
      receiptIssuerName: agentDisplaySettings.receiptIssuerName || '',
      showProcessedByTick: !!agentDisplaySettings.showProcessedByTick,
    });
  }, [agentDisplaySettings]);

  const getDisplayFeeAmount = (amountPaid) => {
    const raw = Number(settingsForm.additionalFeeValue || 0);
    const value = Number.isFinite(raw) ? Math.max(0, raw) : 0;
    if (value <= 0) return 0;
    if (settingsForm.additionalFeeType === 'percent') {
      return (Number(amountPaid || 0) * value) / 100;
    }
    return value;
  };

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    setSettingsFeedback(null);
    try {
      const parsed = Number(settingsForm.additionalFeeValue || 0);
      const safeValue = Number.isFinite(parsed) ? Math.max(0, parsed) : 0;

      const result = await execUpdateAgentSettings({
        additionalFeeType: settingsForm.additionalFeeType === 'percent' ? 'percent' : 'fixed',
        additionalFeeValue: safeValue,
        receiptIssuerName: settingsForm.receiptIssuerName || '',
        showProcessedByTick: !!settingsForm.showProcessedByTick,
      });

      if (result.error) {
        throw new Error(result.error.message.replace(/\[GraphQL\]\s?/g, ''));
      }

      if (!result.data?.maljaniUpdateAgentDisplaySettings?.success) {
        throw new Error(result.data?.maljaniUpdateAgentDisplaySettings?.message || 'Could not save settings.');
      }

      setSettingsFeedback({ type: 'success', msg: 'Settings saved. New receipts will use your updated display options.' });
      settingsResult.reexecute?.({ requestPolicy: 'network-only' });
    } catch (e) {
      setSettingsFeedback({ type: 'error', msg: e.message || 'Could not save settings.' });
    } finally {
      setSavingSettings(false);
    }
  };

  /* ── filtered data ─────────────────────────────────────── */
  const filteredClients = useMemo(() => {
    let list = clients.filter(c => {
      const action = clientActions[c.email];
      if (action === 'archived') return false;
      return true;
    });
    if (clientSearch) {
      const q = clientSearch.toLowerCase();
      list = list.filter(c =>
        (c.name || '').toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q) ||
        (c.phone || '').includes(q)
      );
    }
    return list;
  }, [clients, clientSearch, clientActions]);

  const filteredPolicies = useMemo(() => {
    if (policyFilter === 'all') return policies;
    return policies.filter(p => p.policyStatus === policyFilter);
  }, [policies, policyFilter]);

  const filteredCommissions = useMemo(() => {
    if (commFilter === 'all') return policies.filter(p => (p.agentCommissionAmount || 0) > 0);
    return policies.filter(p => (p.agentCommissionAmount || 0) > 0 && p.agentCommissionStatus === commFilter);
  }, [policies, commFilter]);

  const filteredClaims = useMemo(() => {
    return claimsList.filter(c => {
      if (claimsTypeFilter !== 'all' && c.requestType !== claimsTypeFilter) return false;
      if (claimsStatusFilter !== 'all') {
        const s = (c.status || '').toLowerCase();
        if (claimsStatusFilter === 'pending' && !['new', 'pending', 'pending_fee', 'in_review', 'submitted', 'pending_review', 'documents_required'].includes(s)) return false;
        if (claimsStatusFilter === 'approved' && !['approved', 'approved_by_insurer', 'completed'].includes(s)) return false;
        if (claimsStatusFilter === 'rejected' && !['rejected', 'closed'].includes(s)) return false;
      }
      if (claimsSearch.trim()) {
        const q = claimsSearch.toLowerCase();
        const match = (
          (c.clientName || '').toLowerCase().includes(q) ||
          (c.clientEmail || '').toLowerCase().includes(q) ||
          (c.reference || '').toLowerCase().includes(q) ||
          (c.policyNumber || '').toLowerCase().includes(q) ||
          (c.insurerName || '').toLowerCase().includes(q)
        );
        if (!match) return false;
      }
      return true;
    });
  }, [claimsList, claimsTypeFilter, claimsStatusFilter, claimsSearch]);

  /* ── shared styles ─────────────────────────────────────── */
  const cardStyle = {
    background: 'var(--glass-bg, rgba(255,255,255,0.04))',
    border: '1px solid var(--glass-border, rgba(255,255,255,0.08))',
    borderRadius: '16px',
    backdropFilter: 'blur(20px)',
  };
  const inputStyle = {
    background: 'rgba(255,255,255,0.06)',
    border: '1px solid rgba(255,255,255,0.12)',
    borderRadius: '8px', padding: '0.55rem 0.85rem',
    color: 'white', fontSize: '0.82rem', outline: 'none', width: '100%', colorScheme: 'dark',
  };
  const optionStyle = { backgroundColor: '#0f172a', color: '#fff' };
  const thStyle = {
    padding: '0.75rem 0.6rem', fontSize: '0.68rem', fontWeight: 700,
    color: 'var(--gold, #d4af37)', letterSpacing: '0.08em', textAlign: 'left',
    borderBottom: '1px solid var(--glass-border)',
  };
  const tdStyle = { padding: '0.85rem 0.6rem', fontSize: '0.82rem', borderBottom: '1px solid rgba(255,255,255,0.04)' };

  /* ── LOADING / ERROR ───────────────────────────────────── */
  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh', gap: '0.8rem' }}>
        <div style={{ width: 28, height: 28, border: '3px solid rgba(255,255,255,0.15)', borderTopColor: 'var(--gold)', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
        <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>Loading agency dashboard…</span>
        <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ ...cardStyle, padding: '2rem', textAlign: 'center', maxWidth: 500, margin: '4rem auto' }}>
        <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>⚠</div>
        <div style={{ color: '#f87171', fontWeight: 600, marginBottom: '0.5rem' }}>Failed to load dashboard</div>
        <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>{error}</div>
      </div>
    );
  }

  /* ══════════════════════════════════════════════════════
   *  RENDER
   * ══════════════════════════════════════════════════════ */
  return (
    <div className="agent-dashboard" style={{ display: 'flex', flexDirection: 'column', gap: mobile ? '1.25rem' : '1.75rem' }}>

      {/* ── HEADER BAR ────────────────────────────────── */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '1rem' }}>
        <div>
          <h2 style={{
            fontFamily: 'var(--font-display, Syne)', fontSize: mobile ? '1.4rem' : '1.8rem',
            fontWeight: 800, margin: 0, display: 'flex', alignItems: 'center', gap: '0.6rem',
          }}>
            {agency?.name || user?.name || 'Agency'} <Badge label={agency?.status?.toUpperCase() || 'ACTIVE'} color="#22c55e" bg="rgba(34,197,94,0.12)" />
          </h2>
          <p style={{ margin: '0.3rem 0 0', color: 'var(--text-muted)', fontSize: '0.8rem' }}>
            Commission rate: <strong style={{ color: 'var(--gold)' }}>{agency?.commissionRate || 0}%</strong>
            {agency?.contactEmail && <> · {agency.contactEmail}</>}
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <NotificationPanel />
          <button onClick={() => setShowProfileEdit(true)} style={{
            background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)',
            borderRadius: '10px', padding: '0.5rem 1rem', color: 'white', cursor: 'pointer',
            fontSize: '0.75rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.4rem',
          }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
            </svg>
            Edit Profile
          </button>
          <button onClick={() => onNavigate?.('wizard')} style={{
            background: 'linear-gradient(135deg, var(--gold, #d4af37), #b8941f)',
            border: 'none', borderRadius: '10px', padding: '0.55rem 1.2rem',
            color: '#0f172a', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 800,
            letterSpacing: '0.04em',
          }}>
            + NEW POLICY
          </button>
        </div>
      </div>

      {/* ── TAB NAV ───────────────────────────────────── */}
      <div style={{
        display: 'flex', gap: mobile ? '0.25rem' : '0.5rem', overflowX: 'auto',
        borderBottom: '1px solid var(--glass-border)',
        paddingBottom: 0,
      }}>
        {TABS.map(t => (
          <button key={t.id} onClick={() => { setActiveTab(t.id); setSelectedSale(null); }} style={{
            background: 'none', border: 'none', cursor: 'pointer',
            padding: mobile ? '0.6rem 0.7rem' : '0.7rem 1.1rem',
            fontSize: mobile ? '0.72rem' : '0.78rem', fontWeight: 600,
            color: activeTab === t.id ? 'var(--gold)' : 'var(--text-muted)',
            borderBottom: activeTab === t.id ? '2px solid var(--gold)' : '2px solid transparent',
            whiteSpace: 'nowrap', transition: 'all 0.2s',
          }}>
            <span style={{ marginRight: '0.35rem' }}>{t.icon}</span>{t.label}
          </button>
        ))}

      </div>

      {/* ═══════════════════════════════════════════════════
       *  SALE DETAIL PANEL (replaces tab content when a sale is selected)
       * ═══════════════════════════════════════════════════ */}
      {selectedSale && (() => {
        const s = selectedSale;
        const ps = getPS(s.policyStatus);
        const pay = getPay(s.paymentStatus);
        const cm = getComm(s.agentCommissionStatus);
        const isUnpaid = s.paymentStatus !== 'confirmed';
        const isSelf = authUser?.email && s.insuredEmail?.toLowerCase() === authUser.email.toLowerCase();
        const loading = actionLoading === s.id;
        const invoiceLoading = actionLoading === `${s.id}-invoice`;
        const receiptLoading = actionLoading === `${s.id}-receipt`;

        const InfoRow = ({ label, value, accent }) => (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.6rem 0', borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
            <span style={{ color: 'var(--text-muted)', fontSize: '0.78rem' }}>{label}</span>
            <span style={{ fontSize: '0.82rem', fontWeight: 600, color: accent || 'white', textAlign: 'right', maxWidth: '60%', wordBreak: 'break-word' }}>{value || '—'}</span>
          </div>
        );

        const SectionCard = ({ title, children }) => (
          <div style={{ ...cardStyle, padding: mobile ? '1.25rem' : '1.5rem' }}>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '0.8rem', textTransform: 'uppercase' }}>{title}</div>
            {children}
          </div>
        );

        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            {/* Back + header */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
              <button onClick={() => setSelectedSale(null)} style={{
                background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: '8px', padding: '0.45rem 0.9rem', color: 'var(--text-muted)', cursor: 'pointer',
                fontSize: '0.78rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.35rem',
              }}>← Back</button>
              <div style={{ flex: 1, minWidth: 0 }}>
                <h3 style={{ fontFamily: 'var(--font-display)', fontSize: mobile ? '1.1rem' : '1.3rem', fontWeight: 800, margin: 0, display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                  <span style={{ color: 'var(--gold)' }}>{getReferenceNumber(s)}</span>
                  {s.policyNumber ? (
                    <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#4ade80', background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.28)', padding: '0.18rem 0.6rem', borderRadius: '6px' }}>
                      Policy #: {s.policyNumber}
                    </span>
                  ) : (
                    <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#fbbf24', background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.25)', padding: '0.18rem 0.55rem', borderRadius: '6px' }}>
                      Policy # Pending Insurer
                    </span>
                  )}
                  <Badge {...ps} />
                </h3>
                <p style={{ margin: '0.2rem 0 0', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                  {s.policyTitle || 'Policy'} · {s.policyInsurerName || 'Insurer'} · {s.region || '—'} · Created {fmtDate(s.createdAt)}
                </p>
              </div>
            </div>

            {/* ── Docked Split-Screen Fulfillment Workspace + One-Click Copy Card + Data Entry ── */}
            <PolicyFulfillmentWorkspace
              sale={s}
              isAdmin={isAdmin}
              restHeaders={restHeaders}
              autoOpenSplitScreen={openSplitScreenOnSelect}
              onSplitScreenClosed={() => setOpenSplitScreenOnSelect(false)}
              onUpdated={(updated) => {
                setSelectedSale(updated);
                reexecutePolicies({ requestPolicy: 'network-only' });
              }}
              onPortalConfigSaved={() => {
                reexecuteInsurers({ requestPolicy: 'network-only' });
                reexecutePolicies({ requestPolicy: 'network-only' });
              }}
            />

            {/* Actions bar */}
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              {isUnpaid && (
                <button onClick={() => { setEditPolicy(s); }} style={{
                  background: 'rgba(59,130,246,0.12)', border: '1px solid rgba(59,130,246,0.25)',
                  borderRadius: '8px', padding: '0.5rem 1rem', cursor: 'pointer',
                  color: '#60a5fa', fontSize: '0.78rem', fontWeight: 700,
                }}>✎ Edit Details</button>
              )}
              {isUnpaid && isSelf && (
                <button onClick={() => { setAssignPolicy(s); }} style={{
                  background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.25)',
                  borderRadius: '8px', padding: '0.5rem 1rem', cursor: 'pointer',
                  color: '#22c55e', fontSize: '0.78rem', fontWeight: 700,
                }}>→ Assign to Client</button>
              )}
              {isUnpaid && (
                <button disabled={loading} onClick={() => handleProceedToPayment(s)} style={{
                  background: 'linear-gradient(135deg, var(--gold), #b8941f)',
                  border: 'none', borderRadius: '8px', padding: '0.5rem 1.2rem', cursor: loading ? 'wait' : 'pointer',
                  color: '#0f172a', fontSize: '0.78rem', fontWeight: 800, opacity: loading ? 0.6 : 1,
                }}>{loading ? 'Processing…' : '💳 Launch Payment'}</button>
              )}
              <button
                disabled={invoiceLoading}
                onClick={() => handleViewPaymentDocument(s.id, 'invoice')}
                title="Print invoice"
                style={{
                  background: 'rgba(59,130,246,0.12)', border: '1px solid rgba(59,130,246,0.25)',
                  borderRadius: '8px', padding: '0.5rem 1rem', cursor: invoiceLoading ? 'wait' : 'pointer',
                  color: '#93c5fd', fontSize: '0.78rem', fontWeight: 700, opacity: invoiceLoading ? 0.6 : 1,
                }}>{invoiceLoading ? 'Loading…' : '📄 Invoice'}</button>
              {!isUnpaid && (
                <button
                  disabled={receiptLoading}
                  onClick={() => handleViewPaymentDocument(s.id, 'receipt')}
                  title="Print payment receipt"
                  style={{
                    background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.25)',
                    borderRadius: '8px', padding: '0.5rem 1rem', cursor: receiptLoading ? 'wait' : 'pointer',
                    color: '#86efac', fontSize: '0.78rem', fontWeight: 700, opacity: receiptLoading ? 0.6 : 1,
                  }}>{receiptLoading ? 'Loading…' : '🧾 Receipt'}</button>
              )}
              <button onClick={() => openClaimRequest(s, false)} style={{
                background: 'rgba(59,130,246,0.12)', border: '1px solid rgba(59,130,246,0.25)',
                borderRadius: '8px', padding: '0.5rem 1rem', cursor: 'pointer',
                color: '#93c5fd', fontSize: '0.78rem', fontWeight: 700,
              }}>Start claim</button>
              <button onClick={() => openRefundRequest(s, false)} style={{
                background: 'rgba(168,85,247,0.12)', border: '1px solid rgba(168,85,247,0.25)',
                borderRadius: '8px', padding: '0.5rem 1rem', cursor: 'pointer',
                color: '#d8b4fe', fontSize: '0.78rem', fontWeight: 700,
              }}>Request refund</button>
              {canPrintCertificate(s) && (
                <button
                  disabled={loading}
                  onClick={() => handleViewCertificate(s.id)}
                  style={{
                    background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.25)',
                    borderRadius: '8px', padding: '0.5rem 1rem', cursor: loading ? 'wait' : 'pointer',
                    color: '#86efac', fontSize: '0.78rem', fontWeight: 700, opacity: loading ? 0.6 : 1,
                  }}
                >
                  {loading ? 'Loading…' : '🖨 Print certificate'}
                </button>
              )}
              {s.policyDocumentUrl ? (
                <a
                  href={s.policyDocumentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: '0.4rem',
                    background: 'rgba(59,130,246,0.15)', border: '1px solid rgba(59,130,246,0.3)',
                    borderRadius: '8px', padding: '0.5rem 1rem', textDecoration: 'none',
                    color: '#60a5fa', fontSize: '0.78rem', fontWeight: 700,
                  }}>
                  📄 View Insurer Policy (Storage) ↗
                </a>
              ) : (
                <span
                  title="Policy documents are issued by the insurer after manual processing."
                  style={{
                    background: 'rgba(212,175,55,0.1)', border: '1px solid rgba(212,175,55,0.3)',
                    borderRadius: '8px', padding: '0.5rem 1rem',
                    color: 'var(--gold)', fontSize: '0.78rem', fontWeight: 700,
                  }}>📄 Insurer document pending</span>
              )}
              <button
                title="Update official policy number or paste external Google Storage link"
                onClick={() => setEditPolicy(s)}
                style={{
                  background: 'rgba(212,175,55,0.15)', border: '1px solid rgba(212,175,55,0.3)',
                  borderRadius: '8px', padding: '0.5rem 1rem', cursor: 'pointer',
                  color: 'var(--gold)', fontSize: '0.78rem', fontWeight: 700,
                }}>
                ✎ Edit Policy &amp; Link Document
              </button>
              <button onClick={() => onNavigate?.('policy-detail', s.policyId)} style={{
                background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: '8px', padding: '0.5rem 1rem', cursor: 'pointer',
                color: 'var(--text-muted)', fontSize: '0.78rem', fontWeight: 600,
              }}>View Product Page</button>
            </div>

            {/* ── Status change row ── */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap',
              background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)',
              borderRadius: '10px', padding: '0.65rem 1rem' }}>
              <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)',
                letterSpacing: '0.08em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>
                Change Status
              </span>
              <select
                value={statusDraft[s.id] ?? s.policyStatus ?? ''}
                onChange={e => setStatusDraft(prev => ({ ...prev, [s.id]: e.target.value }))}
                disabled={statusChanging === s.id}
                style={{ flex: 1, minWidth: 160, ...inputStyle, padding: '0.4rem 0.6rem', fontSize: '0.8rem' }}
              >
                <option value="unconfirmed" style={optionStyle}>Unpaid / Unconfirmed</option>
                <option value="pending_review" style={optionStyle}>Pending Review</option>
                <option value="submitted_to_insurer" style={optionStyle}>Submitted to Insurer</option>
                <option value="approved" style={optionStyle}>Approved</option>
                <option value="verification_ready" style={optionStyle}>Verification Ready</option>
                <option value="active" style={optionStyle}>Active</option>
                <option value="cancelled" style={optionStyle}>Cancelled</option>
                <option value="archived" style={optionStyle}>Archived</option>
              </select>
              <button
                disabled={statusChanging === s.id || (statusDraft[s.id] ?? s.policyStatus) === s.policyStatus}
                onClick={() => handleUpdateStatus(s)}
                style={{
                  background: 'var(--indigo, #316331)', border: 'none', borderRadius: '8px',
                  padding: '0.45rem 1rem', cursor: 'pointer', color: '#fff',
                  fontSize: '0.78rem', fontWeight: 700, whiteSpace: 'nowrap',
                  opacity: (statusChanging === s.id || (statusDraft[s.id] ?? s.policyStatus) === s.policyStatus) ? 0.45 : 1,
                  transition: 'opacity 0.2s',
                }}
              >
                {statusChanging === s.id ? 'Saving…' : 'Apply'}
              </button>
            </div>

            {/* Info grid */}
            <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : 'repeat(2, 1fr)', gap: '1.25rem' }}>
              {/* Buyer / Client */}
              <SectionCard title="Buyer / Client">
                <InfoRow label="Full Name" value={s.insuredNames} />
                <InfoRow label="Email" value={s.insuredEmail} />
                <InfoRow label="Phone" value={s.insuredPhone} />
                <InfoRow label="Date of Birth" value={fmtDate(s.insuredDob)} />
                <InfoRow label="Passport" value={s.passportNumber} />
                <InfoRow label="National ID" value={s.nationalId} />
                <InfoRow label="Occupation" value={s.insuredOccupation} />
                <InfoRow label="Permanent Address" value={s.permanentAddress || s.insuredAddress} />
                <InfoRow label="Postal Address" value={s.postalAddress} />
                <InfoRow label="Country of Origin" value={s.countryOfOrigin} />
                <InfoRow label="Doctor Details" value={s.doctorDetails} />
                <InfoRow label="Agent Name" value={s.agentContactName} />
                <InfoRow label="Agent Contact" value={s.agentContactDetails} />
                {isSelf && (
                  <div style={{ marginTop: '0.5rem', padding: '0.4rem 0.8rem', background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.2)', borderRadius: '6px', fontSize: '0.72rem', color: '#f59e0b', fontWeight: 600 }}>
                    ⚑ Self-policy — you are the agent and the insured
                  </div>
                )}
              </SectionCard>

              {/* Travel Details */}
              <SectionCard title="Travel Details">
                <InfoRow label="Departure" value={fmtDate(s.departure)} />
                <InfoRow label="Return" value={fmtDate(s.returnDate)} />
                <InfoRow label="Duration" value={s.days ? `${s.days} day${s.days > 1 ? 's' : ''}` : '—'} />
                <InfoRow label="Passengers" value={s.passengers} />
                <InfoRow label="Region" value={s.region} />
                <InfoRow label="Purpose of Travel" value={s.travelPurpose} />
                <InfoRow label="Travelling Dependants" value={formatDependants(s.dependantsJson)} />
              </SectionCard>

              {/* Financial */}
              <SectionCard title="Financials">
                {(() => {
                  const displayFee = getDisplayFeeAmount(s.amountPaid);
                  const displayTotal = Number(s.amountPaid || 0) + displayFee;
                  return (
                    <>
                <InfoRow label="Premium" value={fmtKES(s.premium)} accent="var(--gold)" />
                <InfoRow label="Amount Paid" value={fmtKES(s.amountPaid)} accent={isUnpaid ? '#f59e0b' : '#22c55e'} />
                <InfoRow label="Payment Status" value={pay.label} accent={pay.color} />
                {(s.serviceFeeAmount > 0) && <InfoRow label="Service Fee" value={fmtKES(s.serviceFeeAmount)} />}
                {(s.netToInsurer > 0) && <InfoRow label="Net to Insurer" value={fmtKES(s.netToInsurer)} />}
                      {displayFee > 0 && (
                        <InfoRow
                          label="Agency Display Fee"
                          value={`${fmtKES(displayFee)} (${settingsForm.additionalFeeType === 'percent' ? `${settingsForm.additionalFeeValue}%` : 'fixed'})`}
                          accent="#3b82f6"
                        />
                      )}
                      {displayFee > 0 && (
                        <InfoRow
                          label="Client-facing Total"
                          value={fmtKES(displayTotal)}
                          accent="var(--gold)"
                        />
                      )}
                    </>
                  );
                })()}
              </SectionCard>

              {/* Status & Commission */}
              <SectionCard title="Status & Commission">
                <InfoRow label="Policy Status" value={<Badge {...ps} />} />
                <InfoRow label="Workflow" value={s.workflowStatus || '—'} />
                <InfoRow label="Commission" value={fmtKES(s.agentCommissionAmount)} accent="var(--gold)" />
                <InfoRow label="Commission Status" value={<Badge label={cm.label} color={cm.color} bg={cm.bg} />} />
                {s.policyDocumentUrl && (
                  <InfoRow label="Official Document" value={
                    <a href={s.policyDocumentUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#60a5fa', textDecoration: 'underline' }}>
                      Google Storage Link ↗
                    </a>
                  } />
                )}
              </SectionCard>
            </div>
          </div>
        );
      })()}

      {/* ── KPI ROW ───────────────────────────────────── */}
      {!selectedSale && (activeTab === 'overview' || activeTab === 'analytics') && (
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${mobile ? '140px' : '160px'}, 1fr))`, gap: '1rem' }}>
          {[
            { label: 'TOTAL POLICIES', value: stats?.totalPolicies || 0, fmt: v => v },
            { label: 'ACTIVE POLICIES', value: stats?.activePolicies || 0, fmt: v => v, accent: '#22c55e' },
            { label: 'PREMIUM VOLUME', value: stats?.totalPremiumVolume || 0, fmt: fmtKES, accent: 'var(--gold)' },
            { label: 'EARNED COMMISSION', value: stats?.totalCommissionEarned || 0, fmt: fmtKES, accent: '#22c55e' },
            { label: 'PENDING PAYOUT', value: stats?.pendingCommission || 0, fmt: fmtKES, accent: '#f59e0b' },
            { label: 'CLIENTS', value: stats?.totalClients || 0, fmt: v => v },
          ].map((kpi, i) => (
            <div key={i} style={{ ...cardStyle, padding: mobile ? '1rem' : '1.25rem', textAlign: 'center' }}>
              <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '0.4rem' }}>{kpi.label}</div>
              <div style={{ fontSize: mobile ? '1.3rem' : '1.6rem', fontWeight: 800, color: kpi.accent || 'white' }}>{kpi.fmt(kpi.value)}</div>
            </div>
          ))}
        </div>
      )}

      {/* ═══════════════════════════════════════════════════
       *  TAB: OVERVIEW
       * ═══════════════════════════════════════════════════ */}
      {!selectedSale && activeTab === 'overview' && (
        <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : '2fr 1fr', gap: '1.5rem' }}>
          {/* Recent policies */}
          <div style={{ ...cardStyle, padding: mobile ? '1.25rem' : '1.75rem' }}>
            <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem', fontWeight: 700, margin: '0 0 1.25rem' }}>
              Recent Policies
            </h3>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 520 }}>
                <thead>
                  <tr>{['CLIENT','POLICY','DEPARTURE','PREMIUM','STATUS'].map(h => <th key={h} style={thStyle}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {policies.slice(0, 6).map(p => {
                    const ps = getPS(p.policyStatus);
                    return (
                      <tr key={p.id} style={{ cursor: 'pointer' }} onClick={() => setSelectedSale(p)}>
                        <td style={tdStyle}>{p.insuredNames || '—'}</td>
                        <td style={tdStyle}>
                          <div style={{ color: 'var(--gold)', fontWeight: 700, fontSize: '0.78rem' }}>{getReferenceNumber(p)}</div>
                          <div style={{ fontSize: '0.68rem', color: p.policyNumber ? '#4ade80' : 'var(--text-muted)' }}>
                            {p.policyNumber || 'Awaiting Insurer #'}
                          </div>
                        </td>
                        <td style={tdStyle}>{fmtDate(p.departure)}</td>
                        <td style={{ ...tdStyle, fontWeight: 700 }}>{fmtKES(p.amountPaid)}</td>
                        <td style={tdStyle}><Badge {...ps} /></td>
                      </tr>
                    );
                  })}
                  {policies.length === 0 && (
                    <tr><td colSpan={5} style={{ ...tdStyle, textAlign: 'center', color: 'var(--text-muted)' }}>No policies yet</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            {policies.length > 6 && (
              <button onClick={() => setActiveTab('policies')} style={{
                background: 'none', border: 'none', color: 'var(--gold)', cursor: 'pointer',
                fontSize: '0.78rem', fontWeight: 600, marginTop: '1rem', padding: 0,
              }}>View all {policies.length} policies →</button>
            )}
          </div>

          {/* Right: Quick Glance */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            {/* Conversion */}
            <div style={{ ...cardStyle, padding: '1.25rem', textAlign: 'center' }}>
              <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '0.5rem' }}>CONVERSION RATE</div>
              <div style={{ fontSize: '2.2rem', fontWeight: 800, color: 'var(--gold)' }}>{stats?.conversionRate || 0}%</div>
              <div style={{ color: 'var(--text-muted)', fontSize: '0.7rem', marginTop: '0.3rem' }}>Active / Total</div>
            </div>

            {/* Status donut */}
            <div style={{ ...cardStyle, padding: '1.25rem' }}>
              <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '0.8rem', textAlign: 'center' }}>STATUS BREAKDOWN</div>
              <div style={{ display: 'flex', justifyContent: 'center' }}>
                <DonutChart data={statusDist} size={140} />
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.8rem', justifyContent: 'center' }}>
                {statusDist.map((d, i) => (
                  <span key={i} style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: DONUT_COLORS[i % DONUT_COLORS.length], display: 'inline-block' }} />
                    {d.status} ({d.count})
                  </span>
                ))}
              </div>
            </div>

            {/* Top products */}
            <div style={{ ...cardStyle, padding: '1.25rem' }}>
              <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '0.8rem' }}>TOP PRODUCTS</div>
              {topProducts.map((tp, i) => (
                <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.5rem 0', borderBottom: i < topProducts.length - 1 ? '1px solid rgba(255,255,255,0.04)' : 'none' }}>
                  <div>
                    <div style={{ fontSize: '0.82rem', fontWeight: 600 }}>{tp.policyTitle || 'Unknown'}</div>
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>{tp.soldCount} sold</div>
                  </div>
                  <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--gold)' }}>{fmtKES(tp.totalPremium)}</div>
                </div>
              ))}
              {topProducts.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>No data yet</div>}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════
       *  TAB: CLIENTS CRM
       * ═══════════════════════════════════════════════════ */}
      {!selectedSale && activeTab === 'clients' && (
        <div style={{ ...cardStyle, padding: mobile ? '1.25rem' : '1.75rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '1.25rem' }}>
            <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem', fontWeight: 700, margin: 0 }}>
              Client Directory <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', fontWeight: 400 }}>({filteredClients.length})</span>
            </h3>
            <input
              placeholder="Search name, email, phone…"
              value={clientSearch} onChange={e => setClientSearch(e.target.value)}
              style={{ ...inputStyle, maxWidth: 260 }}
            />
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 650 }}>
              <thead>
                <tr>{['CLIENT','EMAIL','PHONE','POLICIES','TOTAL PREMIUM','LAST ACTIVE','ACTIONS'].map(h => <th key={h} style={thStyle}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {filteredClients.map(c => {
                  const signalled = clientActions[c.email] === 'signalled';
                  return (
                    <tr key={c.email} style={{ background: signalled ? 'rgba(245,158,11,0.06)' : 'transparent' }}>
                      <td style={tdStyle}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          <div style={{
                            width: 30, height: 30, borderRadius: '50%',
                            background: 'linear-gradient(135deg, var(--gold), #b8941f)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            fontSize: '0.7rem', fontWeight: 800, color: '#0f172a', flexShrink: 0,
                          }}>
                            {(c.name || '?')[0]?.toUpperCase()}
                          </div>
                          <span style={{ fontWeight: 600 }}>{c.name || '—'}</span>
                          {c.hasActive && <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#22c55e', flexShrink: 0 }} title="Has active policy" />}
                          {signalled && <span style={{ fontSize: '0.7rem', color: '#f59e0b', fontWeight: 700 }}>⚑</span>}
                        </div>
                      </td>
                      <td style={{ ...tdStyle, fontSize: '0.78rem' }}>{c.email}</td>
                      <td style={tdStyle}>{c.phone || '—'}</td>
                      <td style={{ ...tdStyle, textAlign: 'center', fontWeight: 700 }}>{c.policiesCount}</td>
                      <td style={{ ...tdStyle, fontWeight: 700 }}>{fmtKES(c.totalPremium)}</td>
                      <td style={{ ...tdStyle, fontSize: '0.75rem', color: 'var(--text-muted)' }}>{fmtDate(c.lastActivity)}</td>
                      <td style={tdStyle}>
                        <div style={{ display: 'flex', gap: '0.3rem' }}>
                          <button title="Contact via email"
                            onClick={() => window.open(`mailto:${c.email}`, '_blank')}
                            style={{ background: 'rgba(59,130,246,0.12)', border: 'none', borderRadius: '6px', padding: '0.3rem 0.5rem', cursor: 'pointer', color: '#60a5fa', fontSize: '0.7rem', fontWeight: 700 }}>
                            ✉ Contact
                          </button>
                          <button title="Flag for follow-up"
                            onClick={() => setClientActions(prev => ({ ...prev, [c.email]: prev[c.email] === 'signalled' ? undefined : 'signalled' }))}
                            style={{ background: signalled ? 'rgba(245,158,11,0.2)' : 'rgba(245,158,11,0.08)', border: 'none', borderRadius: '6px', padding: '0.3rem 0.5rem', cursor: 'pointer', color: '#f59e0b', fontSize: '0.7rem', fontWeight: 700 }}>
                            ⚑ {signalled ? 'Unflag' : 'Signal'}
                          </button>
                          <button title="Archive client"
                            onClick={() => {
                              if (window.confirm(`Archive ${c.name || c.email}? They'll be hidden from this list.`)) {
                                setClientActions(prev => ({ ...prev, [c.email]: 'archived' }));
                              }
                            }}
                            style={{ background: 'rgba(248,113,113,0.08)', border: 'none', borderRadius: '6px', padding: '0.3rem 0.5rem', cursor: 'pointer', color: '#f87171', fontSize: '0.7rem', fontWeight: 700 }}>
                            ✕ Archive
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredClients.length === 0 && (
                  <tr><td colSpan={7} style={{ ...tdStyle, textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>
                    {clientSearch ? 'No clients match your search' : 'No clients yet — start selling!'}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════
       *  TAB: POLICIES
       * ═══════════════════════════════════════════════════ */}
      {!selectedSale && activeTab === 'policies' && (
        <div style={{ ...cardStyle, padding: mobile ? '1.25rem' : '1.75rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '1.25rem' }}>
            <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem', fontWeight: 700, margin: 0 }}>
              All Policies <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', fontWeight: 400 }}>({filteredPolicies.length})</span>
            </h3>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              {[{ id: 'all', label: 'All' }, ...Object.entries(POLICY_STATUS).map(([id, v]) => ({ id, label: v.label }))].map(f => (
                <button key={f.id} onClick={() => setPolicyFilter(f.id)} style={{
                  background: policyFilter === f.id ? 'var(--gold)' : 'rgba(255,255,255,0.06)',
                  color: policyFilter === f.id ? '#0f172a' : 'var(--text-muted)',
                  border: 'none', borderRadius: '6px', padding: '0.35rem 0.7rem',
                  fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
                }}>
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 780 }}>
              <thead>
                <tr>{['REF / POLICY #','CLIENT','PRODUCT','DEPARTURE','RETURN','PREMIUM','PAYMENT','STATUS','ACTIONS'].map(h => <th key={h} style={thStyle}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {filteredPolicies.map(p => {
                  const ps = getPS(p.policyStatus);
                  const pay = getPay(p.paymentStatus);
                  const isSelf = authUser?.email && p.insuredEmail?.toLowerCase() === authUser.email.toLowerCase();
                  const isUnpaid = p.paymentStatus !== 'confirmed';
                  const canPrint = canPrintCertificate(p);
                  return (
                    <tr key={p.id} style={{ cursor: 'pointer', background: isSelf ? 'rgba(245,158,11,0.04)' : 'transparent' }} onClick={() => setSelectedSale(p)}>
                      <td style={tdStyle}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.18rem' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                            <span style={{ color: 'var(--gold)', fontWeight: 700, fontSize: '0.78rem' }}>{getReferenceNumber(p)}</span>
                            {p.policyDocumentUrl && (
                              <a
                                href={p.policyDocumentUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={e => e.stopPropagation()}
                                title="Open Official Policy Document (Google Storage / PDF)"
                                style={{
                                  display: 'inline-flex', alignItems: 'center', gap: '0.2rem',
                                  padding: '0.12rem 0.42rem', borderRadius: '4px',
                                  fontSize: '0.62rem', fontWeight: 700,
                                  color: '#60a5fa', background: 'rgba(59,130,246,0.15)', textDecoration: 'none',
                                }}
                              >
                                📄 Doc ↗
                              </a>
                            )}
                          </div>
                          <span style={{ fontSize: '0.68rem', fontWeight: 600, color: p.policyNumber ? '#4ade80' : 'var(--text-muted)' }}>
                            {p.policyNumber ? `Policy: ${p.policyNumber}` : '⏳ Awaiting Insurer #'}
                          </span>
                        </div>
                      </td>
                      <td style={tdStyle}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                          {p.insuredNames || '—'}
                          {isSelf && <span style={{
                            display: 'inline-block', padding: '0.12rem 0.45rem', borderRadius: '5px',
                            fontSize: '0.6rem', fontWeight: 800, letterSpacing: '0.04em',
                            color: '#f59e0b', background: 'rgba(245,158,11,0.15)', whiteSpace: 'nowrap',
                          }}>⚑ SELF</span>}
                        </div>
                      </td>
                      <td style={{ ...tdStyle, fontSize: '0.78rem' }}>{p.policyTitle || '—'}</td>
                      <td style={tdStyle}>{fmtDate(p.departure)}</td>
                      <td style={tdStyle}>{fmtDate(p.returnDate)}</td>
                      <td style={{ ...tdStyle, fontWeight: 700 }}>{fmtKES(p.amountPaid)}</td>
                      <td style={tdStyle}><span style={{ color: pay.color, fontWeight: 700, fontSize: '0.75rem' }}>{pay.label}</span></td>
                      <td style={tdStyle}><Badge {...ps} /></td>
                      <td style={tdStyle}>
                        <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }} onClick={e => e.stopPropagation()}>
                          <button
                            title="Open split-screen processing workspace (Left: Client Info | Right: Insurer Portal)"
                            onClick={() => { setOpenSplitScreenOnSelect(true); setSelectedSale(p); }}
                            style={{
                              background: 'linear-gradient(135deg, var(--gold, #f6a623), #d9820b)',
                              border: 'none', borderRadius: '6px',
                              padding: '0.3rem 0.6rem', cursor: 'pointer', color: '#0f172a',
                              fontSize: '0.68rem', fontWeight: 800, whiteSpace: 'nowrap',
                            }}
                          >
                            ⚡ Start Processing
                          </button>
                          <button title="Print invoice" onClick={() => handleViewPaymentDocument(p.id, 'invoice')} style={{
                            background: 'rgba(59,130,246,0.12)', border: 'none', borderRadius: '6px',
                            padding: '0.3rem 0.55rem', cursor: 'pointer', color: '#93c5fd',
                            fontSize: '0.68rem', fontWeight: 700, whiteSpace: 'nowrap',
                          }}>Invoice</button>
                          {!isUnpaid && (
                            <button title="Print payment receipt" onClick={() => handleViewPaymentDocument(p.id, 'receipt')} style={{
                              background: 'rgba(34,197,94,0.12)', border: 'none', borderRadius: '6px',
                              padding: '0.3rem 0.55rem', cursor: 'pointer', color: '#86efac',
                              fontSize: '0.68rem', fontWeight: 700, whiteSpace: 'nowrap',
                            }}>Receipt</button>
                          )}
                          <button title="Start a claim" onClick={() => openClaimRequest(p, false)} style={{
                            background: 'rgba(59,130,246,0.12)', border: 'none', borderRadius: '6px',
                            padding: '0.3rem 0.55rem', cursor: 'pointer', color: '#93c5fd',
                            fontSize: '0.68rem', fontWeight: 700, whiteSpace: 'nowrap',
                          }}>Claim</button>
                          <button title="Request a refund" onClick={() => openRefundRequest(p, false)} style={{
                            background: 'rgba(168,85,247,0.12)', border: 'none', borderRadius: '6px',
                            padding: '0.3rem 0.55rem', cursor: 'pointer', color: '#d8b4fe',
                            fontSize: '0.68rem', fontWeight: 700, whiteSpace: 'nowrap',
                          }}>Refund</button>
                          {canPrint && (
                            <button title="Print verification certificate" onClick={() => handleViewCertificate(p.id)} style={{
                              background: 'rgba(34,197,94,0.12)', border: 'none', borderRadius: '6px',
                              padding: '0.3rem 0.55rem', cursor: 'pointer', color: '#86efac',
                              fontSize: '0.68rem', fontWeight: 700, whiteSpace: 'nowrap',
                            }}>Print cert</button>
                          )}
                          <button title="Edit policy details, insurer policy number & doc link" onClick={() => setEditPolicy(p)} style={{
                            background: 'rgba(59,130,246,0.12)', border: 'none', borderRadius: '6px',
                            padding: '0.3rem 0.55rem', cursor: 'pointer', color: '#60a5fa',
                            fontSize: '0.68rem', fontWeight: 700, whiteSpace: 'nowrap',
                          }}>✎ Edit</button>
                          {isSelf && isUnpaid && (
                            <button title="Assign to a client" onClick={() => setAssignPolicy(p)} style={{
                              background: 'rgba(34,197,94,0.12)', border: 'none', borderRadius: '6px',
                              padding: '0.3rem 0.55rem', cursor: 'pointer', color: '#22c55e',
                              fontSize: '0.68rem', fontWeight: 700, whiteSpace: 'nowrap',
                            }}>→ Assign</button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredPolicies.length === 0 && (
                  <tr><td colSpan={9} style={{ ...tdStyle, textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>No policies found</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════
       *  TAB: CLAIMS & REFUNDS DESK
       * ═══════════════════════════════════════════════════ */}
      {!selectedSale && activeTab === 'claims' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          {/* Top stats */}
          <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${mobile ? '130px' : '170px'}, 1fr))`, gap: '1rem' }}>
            {[
              { label: 'TOTAL INTAKE', value: claimsList.length, color: 'white' },
              { label: 'IN REVIEW / PROCESSING', value: claimsList.filter(c => ['new', 'pending', 'pending_fee', 'in_review', 'submitted', 'pending_review', 'documents_required'].includes((c.status || '').toLowerCase())).length, color: '#f59e0b' },
              { label: 'APPROVED / SETTLED', value: claimsList.filter(c => ['approved', 'approved_by_insurer', 'completed'].includes((c.status || '').toLowerCase())).length, color: '#22c55e' },
              { label: 'FEES PAID', value: claimsList.filter(c => (c.feeStatus || '').toLowerCase() === 'paid').length, color: 'var(--gold)' },
            ].map((st, i) => (
              <div key={i} style={{ ...cardStyle, padding: mobile ? '1rem' : '1.25rem', textAlign: 'center' }}>
                <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '0.4rem' }}>{st.label}</div>
                <div style={{ fontSize: mobile ? '1.3rem' : '1.6rem', fontWeight: 800, color: st.color }}>{st.value}</div>
              </div>
            ))}
          </div>

          {/* Table Card */}
          <div style={{ ...cardStyle, padding: mobile ? '1.25rem' : '1.75rem' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '1.25rem' }}>
              <div>
                <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem', fontWeight: 700, margin: 0 }}>
                  Claims &amp; Refunds Desk <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', fontWeight: 400 }}>({filteredClaims.length})</span>
                </h3>
                <p style={{ margin: '0.3rem 0 0', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                  Manage client claim and refund requests submitted for operations handling with underwriters.
                </p>
              </div>

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  onClick={() => openClaimRequest(null, true)}
                  style={{
                    background: 'linear-gradient(135deg, var(--gold), #b8941f)',
                    border: 'none', borderRadius: '8px', padding: '0.45rem 0.9rem',
                    color: '#0f172a', fontSize: '0.74rem', fontWeight: 800, cursor: 'pointer',
                    display: 'flex', alignItems: 'center', gap: '0.35rem',
                  }}
                >
                  + New Request on Behalf
                </button>
                <button
                  onClick={fetchClaims}
                  disabled={claimsLoading}
                  style={{
                    background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)',
                    borderRadius: '8px', padding: '0.45rem 0.8rem', color: 'white',
                    fontSize: '0.74rem', fontWeight: 600, cursor: 'pointer',
                  }}
                >
                  {claimsLoading ? 'Refreshing…' : '↻ Refresh'}
                </button>
              </div>
            </div>

            {/* Filter controls row */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center', marginBottom: '1.25rem' }}>
              {/* Type pills */}
              <div style={{ display: 'flex', gap: '0.3rem', background: 'rgba(255,255,255,0.04)', padding: '0.2rem', borderRadius: '8px' }}>
                {[
                  { id: 'all', label: 'All Types' },
                  { id: 'claim', label: 'Claims' },
                  { id: 'refund', label: 'Refunds' },
                ].map(t => (
                  <button
                    key={t.id}
                    onClick={() => setClaimsTypeFilter(t.id)}
                    style={{
                      background: claimsTypeFilter === t.id ? 'var(--gold)' : 'transparent',
                      color: claimsTypeFilter === t.id ? '#0f172a' : 'var(--text-muted)',
                      border: 'none', borderRadius: '6px', padding: '0.35rem 0.75rem',
                      fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer',
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {/* Status filter */}
              <div style={{ display: 'flex', gap: '0.3rem', background: 'rgba(255,255,255,0.04)', padding: '0.2rem', borderRadius: '8px' }}>
                {[
                  { id: 'all', label: 'All Statuses' },
                  { id: 'pending', label: 'Processing' },
                  { id: 'approved', label: 'Approved' },
                  { id: 'rejected', label: 'Rejected' },
                ].map(s => (
                  <button
                    key={s.id}
                    onClick={() => setClaimsStatusFilter(s.id)}
                    style={{
                      background: claimsStatusFilter === s.id ? 'rgba(255,255,255,0.15)' : 'transparent',
                      color: claimsStatusFilter === s.id ? '#ffffff' : 'var(--text-muted)',
                      border: 'none', borderRadius: '6px', padding: '0.35rem 0.75rem',
                      fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer',
                    }}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              {/* Search input */}
              <div style={{ flex: 1, minWidth: 200 }}>
                <input
                  type="text"
                  placeholder="Search client, ref, policy #, insurer…"
                  value={claimsSearch}
                  onChange={e => setClaimsSearch(e.target.value)}
                  style={{ ...inputStyle, padding: '0.45rem 0.85rem' }}
                />
              </div>
            </div>

            {/* Error or Loading */}
            {claimsLoading && claimsList.length === 0 && (
              <div style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                Loading claims and refund records…
              </div>
            )}
            {claimsError && (
              <div style={{ padding: '0.8rem 1rem', borderRadius: '8px', background: 'rgba(248,113,113,0.1)', color: '#f87171', fontSize: '0.82rem', marginBottom: '1rem' }}>
                {claimsError}
              </div>
            )}

            {/* Table */}
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 840 }}>
                <thead>
                  <tr>
                    {['REF & DATE', 'CLIENT', 'TYPE', 'INSURER & POLICY #', 'AMOUNT CLAIMED', 'SERVICE FEE', 'STATUS', 'ACTIONS'].map(h => (
                      <th key={h} style={thStyle}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredClaims.map(c => {
                    const isClaim = c.requestType === 'claim';
                    const statusColors = {
                      new: { label: 'New Intake', color: '#60a5fa', bg: 'rgba(59,130,246,0.12)' },
                      pending_fee: { label: 'Pending Fee', color: '#f59e0b', bg: 'rgba(245,158,11,0.12)' },
                      documents_required: { label: 'Docs Required', color: '#f97316', bg: 'rgba(249,115,22,0.12)' },
                      in_review: { label: 'In Review', color: '#a78bfa', bg: 'rgba(167,139,250,0.12)' },
                      submitted: { label: 'With Insurer', color: '#06b6d4', bg: 'rgba(6,182,212,0.12)' },
                      approved: { label: 'Approved', color: '#22c55e', bg: 'rgba(34,197,94,0.12)' },
                      rejected: { label: 'Rejected', color: '#f87171', bg: 'rgba(248,113,113,0.12)' },
                    };
                    const sBadge = statusColors[c.status] || { label: c.status || 'Pending', color: '#94a3b8', bg: 'rgba(148,163,184,0.1)' };
                    const feePaid = (c.feeStatus || '').toLowerCase() === 'paid';

                    return (
                      <tr key={c.id} style={{ transition: 'background 0.15s' }}>
                        <td style={tdStyle}>
                          <div style={{ fontWeight: 700, color: 'var(--gold)', fontSize: '0.78rem' }}>{c.reference || `#${c.id}`}</div>
                          <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>{fmtDate(c.createdAt)}</div>
                        </td>
                        <td style={tdStyle}>
                          <div style={{ fontWeight: 600, color: '#fff' }}>{c.clientName || '—'}</div>
                          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{c.clientEmail || c.clientPhone || '—'}</div>
                        </td>
                        <td style={tdStyle}>
                          <span style={{
                            display: 'inline-block', padding: '0.15rem 0.5rem', borderRadius: '4px',
                            fontSize: '0.66rem', fontWeight: 700, letterSpacing: '0.04em',
                            color: isClaim ? '#38bdf8' : '#e879f9',
                            background: isClaim ? 'rgba(56,189,248,0.12)' : 'rgba(232,121,249,0.12)',
                          }}>
                            {isClaim ? 'CLAIM' : 'REFUND'}
                          </span>
                        </td>
                        <td style={tdStyle}>
                          <div style={{ fontWeight: 600 }}>{c.insurerName || '—'}</div>
                          <div style={{ fontSize: '0.72rem', color: 'var(--gold)' }}>{c.policyNumber || 'External/Pending'}</div>
                        </td>
                        <td style={{ ...tdStyle, fontWeight: 700 }}>
                          {c.requestedAmount > 0 ? `${c.currency || 'KES'} ${Number(c.requestedAmount).toLocaleString('en-KE')}` : '—'}
                        </td>
                        <td style={tdStyle}>
                          {c.feeAmount > 0 ? (
                            <div>
                              <div style={{ fontSize: '0.78rem', fontWeight: 600 }}>{c.currency || 'KES'} {Number(c.feeAmount).toLocaleString('en-KE')}</div>
                              <span style={{
                                fontSize: '0.62rem', fontWeight: 700,
                                color: feePaid ? '#22c55e' : '#f59e0b',
                              }}>
                                {feePaid ? '✓ Fee Paid' : '⏳ Pending Fee'}
                              </span>
                            </div>
                          ) : (
                            <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>Free / Included</span>
                          )}
                        </td>
                        <td style={tdStyle}>
                          <Badge label={sBadge.label} color={sBadge.color} bg={sBadge.bg} />
                        </td>
                        <td style={tdStyle}>
                          <div style={{ display: 'flex', gap: '0.35rem' }}>
                            <button
                              onClick={() => handleOpenClaimReview(c)}
                              style={{
                                background: 'rgba(212,175,55,0.15)', border: '1px solid rgba(212,175,55,0.3)',
                                borderRadius: '6px', padding: '0.35rem 0.65rem', cursor: 'pointer',
                                color: 'var(--gold)', fontSize: '0.72rem', fontWeight: 700, whiteSpace: 'nowrap',
                              }}
                            >
                              Manage / Update
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {!claimsLoading && filteredClaims.length === 0 && (
                    <tr>
                      <td colSpan={8} style={{ ...tdStyle, textAlign: 'center', color: 'var(--text-muted)', padding: '2.5rem' }}>
                        {claimsSearch || claimsTypeFilter !== 'all' || claimsStatusFilter !== 'all'
                          ? 'No claims match your active filters.'
                          : 'No claims or refunds have been submitted yet.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════
       *  TAB: COMMISSIONS
       * ═══════════════════════════════════════════════════ */}
      {!selectedSale && activeTab === 'commissions' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          {/* Commission summary cards */}
          <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${mobile ? '140px' : '180px'}, 1fr))`, gap: '1rem' }}>
            {[
              { label: 'TOTAL EARNED', value: fmtKES(stats?.totalCommissionEarned || 0), color: '#22c55e' },
              { label: 'PENDING PAYOUT', value: fmtKES(stats?.pendingCommission || 0), color: '#f59e0b' },
              { label: 'DISPUTED', value: fmtKES(stats?.disputedCommission || 0), color: '#f87171' },
            ].map((c, i) => (
              <div key={i} style={{ ...cardStyle, padding: '1.25rem', textAlign: 'center' }}>
                <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '0.4rem' }}>{c.label}</div>
                <div style={{ fontSize: '1.4rem', fontWeight: 800, color: c.color }}>{c.value}</div>
              </div>
            ))}
          </div>

          {/* Commission table */}
          <div style={{ ...cardStyle, padding: mobile ? '1.25rem' : '1.75rem' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '1.25rem' }}>
              <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem', fontWeight: 700, margin: 0 }}>Commission Ledger</h3>
              <div style={{ display: 'flex', gap: '0.4rem' }}>
                {[{ id: 'all', label: 'All' }, { id: 'unpaid', label: 'Unpaid' }, { id: 'paid', label: 'Paid' }, { id: 'received', label: 'Received' }, { id: 'disputed', label: 'Disputed' }].map(f => (
                  <button key={f.id} onClick={() => setCommFilter(f.id)} style={{
                    background: commFilter === f.id ? 'var(--gold)' : 'rgba(255,255,255,0.06)',
                    color: commFilter === f.id ? '#0f172a' : 'var(--text-muted)',
                    border: 'none', borderRadius: '6px', padding: '0.35rem 0.7rem',
                    fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer',
                  }}>
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 600 }}>
                <thead>
                  <tr>{['POLICY #','CLIENT','PREMIUM','COMMISSION','STATUS','DATE'].map(h => <th key={h} style={thStyle}>{h}</th>)}</tr>
                </thead>
                <tbody>
                  {filteredCommissions.map(p => {
                    const cm = getComm(p.agentCommissionStatus);
                    return (
                      <tr key={p.id}>
                        <td style={tdStyle}><span style={{ color: 'var(--gold)', fontWeight: 600, fontSize: '0.78rem' }}>{p.policyNumber}</span></td>
                        <td style={tdStyle}>{p.insuredNames || '—'}</td>
                        <td style={{ ...tdStyle, fontWeight: 700 }}>{fmtKES(p.amountPaid)}</td>
                        <td style={{ ...tdStyle, fontWeight: 800, fontSize: '0.9rem' }}>{fmtKES(p.agentCommissionAmount)}</td>
                        <td style={tdStyle}><Badge label={cm.label} color={cm.color} bg={cm.bg} /></td>
                        <td style={{ ...tdStyle, color: 'var(--text-muted)', fontSize: '0.78rem' }}>{fmtDate(p.createdAt)}</td>
                      </tr>
                    );
                  })}
                  {filteredCommissions.length === 0 && (
                    <tr><td colSpan={6} style={{ ...tdStyle, textAlign: 'center', color: 'var(--text-muted)', padding: '2rem' }}>No commission records</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════
       *  TAB: ANALYTICS
       * ═══════════════════════════════════════════════════ */}
      {!selectedSale && activeTab === 'analytics' && (
        <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : '1fr 1fr', gap: '1.5rem' }}>
          {/* Revenue chart */}
          <div style={{ ...cardStyle, padding: '1.5rem' }}>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '1rem' }}>MONTHLY PREMIUM VOLUME</div>
            {monthly.length > 0 ? (
              <BarChart data={monthly} dataKey="premium" color="var(--gold, #d4af37)" />
            ) : (
              <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem', textAlign: 'center', padding: '2rem 0' }}>No data yet</div>
            )}
          </div>

          {/* Commission trend */}
          <div style={{ ...cardStyle, padding: '1.5rem' }}>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '1rem' }}>MONTHLY COMMISSION</div>
            {monthly.length > 0 ? (
              <BarChart data={monthly} dataKey="commission" color="#22c55e" />
            ) : (
              <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem', textAlign: 'center', padding: '2rem 0' }}>No data yet</div>
            )}
          </div>

          {/* New clients per month */}
          <div style={{ ...cardStyle, padding: '1.5rem' }}>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '1rem' }}>NEW CLIENTS PER MONTH</div>
            {monthly.length > 0 ? (
              <BarChart data={monthly} dataKey="clients" color="#a78bfa" />
            ) : (
              <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem', textAlign: 'center', padding: '2rem 0' }}>No data yet</div>
            )}
          </div>

          {/* Policies per month */}
          <div style={{ ...cardStyle, padding: '1.5rem' }}>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '1rem' }}>POLICIES PER MONTH</div>
            {monthly.length > 0 ? (
              <BarChart data={monthly} dataKey="policies" color="#06b6d4" />
            ) : (
              <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem', textAlign: 'center', padding: '2rem 0' }}>No data yet</div>
            )}
          </div>

          {/* Status distribution (full width) */}
          <div style={{ ...cardStyle, padding: '1.5rem', gridColumn: mobile ? '1' : '1 / -1' }}>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '1rem' }}>POLICY STATUS DISTRIBUTION</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: '2rem' }}>
              <DonutChart data={statusDist} size={180} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {statusDist.map((d, i) => {
                  const ps = getPS(d.status);
                  return (
                    <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ width: 10, height: 10, borderRadius: '3px', background: DONUT_COLORS[i % DONUT_COLORS.length], flexShrink: 0 }} />
                      <span style={{ fontSize: '0.8rem', minWidth: 80 }}>{ps.label}</span>
                      <span style={{ fontSize: '0.8rem', fontWeight: 700 }}>{d.count}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Top products full-width */}
          <div style={{ ...cardStyle, padding: '1.5rem', gridColumn: mobile ? '1' : '1 / -1' }}>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.65rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: '1rem' }}>TOP SELLING PRODUCTS</div>
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${mobile ? '200px' : '220px'}, 1fr))`, gap: '1rem' }}>
              {topProducts.map((tp, i) => (
                <div key={i} style={{ ...cardStyle, padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  <div style={{ fontSize: '0.9rem', fontWeight: 700 }}>{tp.policyTitle || 'Unknown'}</div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>{tp.soldCount} sold</span>
                    <span style={{ color: 'var(--gold)', fontWeight: 700, fontSize: '0.82rem' }}>{fmtKES(tp.totalPremium)}</span>
                  </div>
                  {/* Mini progress bar */}
                  <div style={{ height: 4, borderRadius: 2, background: 'rgba(255,255,255,0.08)', marginTop: '0.3rem' }}>
                    <div style={{
                      height: '100%', borderRadius: 2, background: DONUT_COLORS[i % DONUT_COLORS.length],
                      width: `${Math.min(100, (tp.soldCount / Math.max(...topProducts.map(t => t.soldCount), 1)) * 100)}%`,
                    }} />
                  </div>
                </div>
              ))}
              {topProducts.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>No data yet</div>}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════
       *  TAB: SETTINGS
       * ═══════════════════════════════════════════════════ */}
      {!selectedSale && activeTab === 'settings' && (
        <div style={{ ...cardStyle, padding: mobile ? '1.25rem' : '1.75rem', maxWidth: 880 }}>
          <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem', fontWeight: 700, margin: 0 }}>
            Agency Document & Fee Settings
          </h3>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.82rem', margin: '0.5rem 0 1.2rem' }}>
            These values are display-only for your agency documents and client-facing totals. They do not change backend processed totals, settlement, or insurer remittance.
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : '1fr 1fr', gap: '1rem' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
              <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase' }}>Additional Fee Type</span>
              <select
                value={settingsForm.additionalFeeType}
                onChange={(e) => setSettingsForm(prev => ({ ...prev, additionalFeeType: e.target.value }))}
                style={{ ...inputStyle }}
              >
                <option value="fixed" style={optionStyle}>Fixed Amount</option>
                <option value="percent" style={optionStyle}>Percentage</option>
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
              <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                Additional Fee Value {settingsForm.additionalFeeType === 'percent' ? '(%)' : '(KES)'}
              </span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={settingsForm.additionalFeeValue}
                onChange={(e) => setSettingsForm(prev => ({ ...prev, additionalFeeValue: e.target.value }))}
                style={{ ...inputStyle }}
                placeholder={settingsForm.additionalFeeType === 'percent' ? 'e.g. 5' : 'e.g. 500'}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', gridColumn: mobile ? '1' : '1 / -1' }}>
              <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                Invoice & Receipt Issuer Name
              </span>
              <input
                type="text"
                value={settingsForm.receiptIssuerName}
                onChange={(e) => setSettingsForm(prev => ({ ...prev, receiptIssuerName: e.target.value }))}
                style={{ ...inputStyle }}
                placeholder="e.g. Safara Travels Ltd"
                maxLength={120}
              />
              <span style={{ color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                Shown in the “From” section of documents you generate for clients.
              </span>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', gridColumn: mobile ? '1' : '1 / -1', marginTop: '0.2rem' }}>
              <input
                type="checkbox"
                checked={!!settingsForm.showProcessedByTick}
                onChange={(e) => setSettingsForm(prev => ({ ...prev, showProcessedByTick: e.target.checked }))}
              />
              <span style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>Show “Processed by TICK” on invoice/receipt documents</span>
            </label>
          </div>

          <div style={{ marginTop: '1rem', padding: '0.9rem 1rem', borderRadius: '10px', background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(59,130,246,0.2)' }}>
            <div style={{ fontSize: '0.78rem', color: '#93c5fd', fontWeight: 700, marginBottom: '0.35rem' }}>Preview Note</div>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
              Example: if processed amount is KES 10,000 and your display fee is {settingsForm.additionalFeeType === 'percent' ? `${settingsForm.additionalFeeValue || 0}%` : `KES ${settingsForm.additionalFeeValue || 0}`}, the client-facing total is shown separately while official processed totals remain unchanged.
            </div>
          </div>

          {settingsFeedback && (
            <div style={{
              marginTop: '1rem',
              padding: '0.75rem 0.9rem',
              borderRadius: '8px',
              fontSize: '0.8rem',
              color: settingsFeedback.type === 'success' ? '#22c55e' : '#f87171',
              background: settingsFeedback.type === 'success' ? 'rgba(34,197,94,0.08)' : 'rgba(248,113,113,0.08)',
              border: settingsFeedback.type === 'success' ? '1px solid rgba(34,197,94,0.25)' : '1px solid rgba(248,113,113,0.25)',
            }}>
              {settingsFeedback.msg}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '1.1rem' }}>
            <button
              onClick={handleSaveSettings}
              disabled={savingSettings}
              style={{
                background: 'linear-gradient(135deg, var(--gold, #d4af37), #b8941f)',
                border: 'none',
                borderRadius: '10px',
                padding: '0.6rem 1.2rem',
                color: '#0f172a',
                cursor: savingSettings ? 'wait' : 'pointer',
                fontSize: '0.76rem',
                fontWeight: 800,
                letterSpacing: '0.04em',
                opacity: savingSettings ? 0.65 : 1,
              }}
            >
              {savingSettings ? 'Saving…' : 'Save Settings'}
            </button>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════
       *  ADMIN: INSURER PORTAL CONFIGURATION (Inside Settings Tab)
       * ═══════════════════════════════════════════════════ */}
      {!selectedSale && activeTab === 'settings' && isAdmin && (
        <div style={{ ...cardStyle, padding: mobile ? '1.25rem' : '1.75rem', maxWidth: 920 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap', marginBottom: '1.25rem' }}>
            <div>
              <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem', fontWeight: 700, margin: 0 }}>
                Insurer Portal Configuration <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', fontWeight: 400 }}>({insurersList.length})</span>
              </h3>
              <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem', margin: '0.35rem 0 0', lineHeight: 1.5 }}>
                Configure each insurer&apos;s direct data-entry portal URL and optional navigation hints. CRM staff use these links to launch the insurer portal in a docked split-screen window.
              </p>
            </div>
            <button
              type="button"
              onClick={() => reexecuteInsurers({ requestPolicy: 'network-only' })}
              style={{
                background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.14)',
                borderRadius: '8px', padding: '0.45rem 0.85rem', color: '#fff',
                fontSize: '0.74rem', fontWeight: 600, cursor: 'pointer',
              }}
            >
              ↻ Refresh Insurers
            </button>
          </div>

          {insurersResult.fetching && insurersList.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: '0.84rem', padding: '1rem 0' }}>Loading insurer profiles…</div>
          ) : insurersList.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: '0.84rem', padding: '1rem 0' }}>No insurer profiles found.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              {insurersList.map(ins => {
                const draft = insurerPortalDrafts[ins.id] || { portalUrl: ins.portalUrl || '', portalNotes: ins.portalNotes || '' };
                const isSaving = savingInsurerId === ins.id;
                const msg = insurerPortalMsg[ins.id];
                const hasConfiguredUrl = Boolean(ins.portalUrl);

                return (
                  <div
                    key={ins.id}
                    style={{
                      padding: '1rem 1.15rem', borderRadius: '12px',
                      background: 'rgba(255,255,255,0.03)',
                      border: hasConfiguredUrl ? '1px solid rgba(34,197,94,0.22)' : '1px solid rgba(245,158,11,0.28)',
                      display: 'flex', flexDirection: 'column', gap: '0.75rem',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                        {ins.logoUrl ? (
                          <img src={ins.logoUrl} alt={ins.name} style={{ width: 28, height: 28, borderRadius: '6px', objectFit: 'contain', background: '#fff', padding: '2px' }} />
                        ) : (
                          <span style={{ width: 28, height: 28, borderRadius: '6px', background: 'rgba(246,166,35,0.14)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85rem' }}>🏦</span>
                        )}
                        <strong style={{ fontSize: '0.9rem', color: '#fff' }}>{ins.name}</strong>
                      </div>
                      <Badge
                        label={hasConfiguredUrl ? 'Portal Configured' : 'Portal URL Missing'}
                        color={hasConfiguredUrl ? '#22c55e' : '#f59e0b'}
                        bg={hasConfiguredUrl ? 'rgba(34,197,94,0.12)' : 'rgba(245,158,11,0.14)'}
                      />
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : '1.3fr 0.9fr 1fr', gap: '0.75rem' }}>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                        <span style={{ fontSize: '0.67rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                          Portal URL (portalUrl)
                        </span>
                        <input
                          type="url"
                          value={draft.portalUrl}
                          onChange={e => setInsurerPortalDrafts(prev => ({
                            ...prev,
                            [ins.id]: { ...draft, portalUrl: e.target.value },
                          }))}
                          placeholder="https://portal.insurer.com/login"
                          style={inputStyle}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                        <span style={{ fontSize: '0.67rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                          Login Email / Agent Code
                        </span>
                        <input
                          type="text"
                          value={draft.portalUsername || ''}
                          onChange={e => setInsurerPortalDrafts(prev => ({
                            ...prev,
                            [ins.id]: { ...draft, portalUsername: e.target.value },
                          }))}
                          placeholder="e.g. ops@tick.co.ke or TIC-042"
                          style={inputStyle}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                        <span style={{ fontSize: '0.67rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                          Portal Notes / Hints (portalNotes)
                        </span>
                        <input
                          type="text"
                          value={draft.portalNotes}
                          onChange={e => setInsurerPortalDrafts(prev => ({
                            ...prev,
                            [ins.id]: { ...draft, portalNotes: e.target.value },
                          }))}
                          placeholder="e.g. Travel → Individual → Issue Policy"
                          style={inputStyle}
                        />
                      </label>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                      <div style={{ fontSize: '0.74rem' }}>
                        {msg && (
                          <span style={{ color: msg.type === 'success' ? '#4ade80' : '#f87171', fontWeight: 600 }}>
                            {msg.type === 'success' ? '✓ ' : '✕ '}{msg.text}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => handleSaveInsurerPortal(ins.id)}
                        style={{
                          background: 'linear-gradient(135deg, var(--gold, #d4af37), #b8941f)',
                          border: 'none', borderRadius: '8px', padding: '0.48rem 1rem',
                          color: '#0f172a', fontSize: '0.74rem', fontWeight: 800,
                          cursor: isSaving ? 'wait' : 'pointer', opacity: isSaving ? 0.65 : 1,
                        }}
                      >
                        {isSaving ? 'Saving…' : 'Save Portal Config'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ── MODALS ──────────────────────────────────── */}
      {showProfileEdit && <ProfileEditModal onClose={() => setShowProfileEdit(false)} />}
      {editPolicy && (
        <PolicyEditModal
          policy={editPolicy}
          onClose={() => setEditPolicy(null)}
          onSaved={() => { setEditPolicy(null); polResult.reexecute?.({ requestPolicy: 'network-only' }); }}
        />
      )}
      {assignPolicy && (
        <AssignClientModal
          policy={assignPolicy}
          clients={clients}
          onClose={() => setAssignPolicy(null)}
          onAssigned={() => { setAssignPolicy(null); polResult.reexecute?.({ requestPolicy: 'network-only' }); dashResult.reexecute?.({ requestPolicy: 'network-only' }); }}
        />
      )}

      {/* Claim / Refund Review & Operational Update Modal */}
      {selectedClaim && claimEditForm && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9999,
          background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(8px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem',
        }}>
          <div style={{
            ...cardStyle, width: '100%', maxWidth: 640, maxHeight: '90vh', overflowY: 'auto',
            padding: mobile ? '1.5rem' : '2rem', display: 'flex', flexDirection: 'column', gap: '1.25rem',
            boxShadow: '0 20px 40px rgba(0,0,0,0.5)', border: '1px solid rgba(212,175,55,0.3)',
          }}>
            {/* Modal Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '1px solid var(--glass-border)', paddingBottom: '1rem' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '1.2rem', fontWeight: 800, margin: 0 }}>
                    {selectedClaim.requestType === 'claim' ? 'Claim Request' : 'Refund Request'}: {selectedClaim.reference || `#${selectedClaim.id}`}
                  </h3>
                  <span style={{
                    fontSize: '0.65rem', fontWeight: 700, padding: '0.15rem 0.5rem', borderRadius: '4px',
                    color: selectedClaim.requestType === 'claim' ? '#38bdf8' : '#e879f9',
                    background: selectedClaim.requestType === 'claim' ? 'rgba(56,189,248,0.15)' : 'rgba(232,121,249,0.15)',
                  }}>
                    {selectedClaim.requestType?.toUpperCase()}
                  </span>
                </div>
                <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                  Submitted on {fmtDate(selectedClaim.createdAt)}
                </div>
              </div>
              <button
                onClick={() => { setSelectedClaim(null); setClaimEditForm(null); }}
                style={{ background: 'none', border: 'none', color: 'var(--text-muted)', fontSize: '1.4rem', cursor: 'pointer', lineHeight: 1 }}
              >
                ✕
              </button>
            </div>

            {/* Request Summary Info */}
            <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : '1fr 1fr', gap: '0.8rem', background: 'rgba(255,255,255,0.03)', padding: '1rem', borderRadius: '10px' }}>
              <div>
                <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Client Details</span>
                <div style={{ fontWeight: 600, fontSize: '0.84rem', marginTop: '0.15rem' }}>{selectedClaim.clientName}</div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{selectedClaim.clientEmail}</div>
                {selectedClaim.clientPhone && <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{selectedClaim.clientPhone}</div>}
              </div>
              <div>
                <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Insurer &amp; Policy</span>
                <div style={{ fontWeight: 600, fontSize: '0.84rem', marginTop: '0.15rem' }}>{selectedClaim.insurerName || '—'}</div>
                <div style={{ fontSize: '0.75rem', color: 'var(--gold)' }}>{selectedClaim.policyNumber || 'External Policy'}</div>
              </div>
              {selectedClaim.incidentDate && (
                <div>
                  <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Incident Date &amp; Type</span>
                  <div style={{ fontSize: '0.78rem', marginTop: '0.15rem' }}>{fmtDate(selectedClaim.incidentDate)} · {selectedClaim.incidentType || 'General'}</div>
                </div>
              )}
              {selectedClaim.requestedAmount > 0 && (
                <div>
                  <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Claimed Amount</span>
                  <div style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--gold)', marginTop: '0.15rem' }}>
                    {selectedClaim.currency || 'KES'} {Number(selectedClaim.requestedAmount).toLocaleString('en-KE')}
                  </div>
                </div>
              )}
              {selectedClaim.refundReason && (
                <div style={{ gridColumn: mobile ? '1' : '1 / -1' }}>
                  <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Reason for Cancellation / Refund</span>
                  <div style={{ fontSize: '0.78rem', color: 'white', marginTop: '0.15rem' }}>{selectedClaim.refundReason}</div>
                </div>
              )}
              {selectedClaim.payoutMethod && (
                <div style={{ gridColumn: mobile ? '1' : '1 / -1' }}>
                  <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Payout Destination</span>
                  <div style={{ fontSize: '0.78rem', color: '#86efac', marginTop: '0.15rem' }}>
                    {selectedClaim.payoutMethod?.toUpperCase()}: {selectedClaim.payoutAccountDetails || 'Provided'}
                  </div>
                </div>
              )}
              {selectedClaim.description && (
                <div style={{ gridColumn: mobile ? '1' : '1 / -1' }}>
                  <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Description</span>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.15rem', whiteSpace: 'pre-wrap' }}>{selectedClaim.description}</div>
                </div>
              )}
              {selectedClaim.proofDocumentUrl && (
                <div style={{ gridColumn: mobile ? '1' : '1 / -1', marginTop: '0.2rem' }}>
                  <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Attached Document</span>
                  <div style={{ marginTop: '0.2rem' }}>
                    <a
                      href={selectedClaim.proofDocumentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ color: '#60a5fa', fontSize: '0.78rem', textDecoration: 'underline' }}
                    >
                      📄 Open Uploaded Document / Evidence ↗
                    </a>
                  </div>
                </div>
              )}
            </div>

            {/* Operations Edit Controls */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem', borderTop: '1px solid var(--glass-border)', paddingTop: '1rem' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--gold)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                Operations &amp; Underwriter Handling
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : '1fr 1fr', gap: '0.8rem' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>Workflow Status</span>
                  <select
                    value={claimEditForm.status}
                    onChange={e => setClaimEditForm(prev => ({ ...prev, status: e.target.value }))}
                    style={{ ...inputStyle, padding: '0.45rem 0.65rem' }}
                  >
                    <option value="new" style={optionStyle}>New Intake</option>
                    <option value="pending_fee" style={optionStyle}>Awaiting Assistance Fee</option>
                    <option value="documents_required" style={optionStyle}>Additional Documents Required</option>
                    <option value="in_review" style={optionStyle}>Operations In Review</option>
                    <option value="submitted" style={optionStyle}>Submitted to Insurer Portal</option>
                    <option value="approved" style={optionStyle}>Approved / Settled</option>
                    <option value="rejected" style={optionStyle}>Rejected / Closed</option>
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>Assistance Fee Status</span>
                  <select
                    value={claimEditForm.feeStatus}
                    onChange={e => setClaimEditForm(prev => ({ ...prev, feeStatus: e.target.value }))}
                    style={{ ...inputStyle, padding: '0.45rem 0.65rem' }}
                  >
                    <option value="pending" style={optionStyle}>Pending Payment</option>
                    <option value="paid" style={optionStyle}>Paid</option>
                    <option value="waived" style={optionStyle}>Waived / Included</option>
                  </select>
                </label>
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                  Underwriter Reference / Payment Ref
                </span>
                <input
                  type="text"
                  placeholder="e.g. GA-CLM-9823 or MPESA ref"
                  value={claimEditForm.paymentReference}
                  onChange={e => setClaimEditForm(prev => ({ ...prev, paymentReference: e.target.value }))}
                  style={inputStyle}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                  Operations Remarks / Notes (Shared with client)
                </span>
                <textarea
                  rows={3}
                  placeholder="Notes on underwriter communication, required doctor receipts, or payout updates…"
                  value={claimEditForm.adminNotes}
                  onChange={e => setClaimEditForm(prev => ({ ...prev, adminNotes: e.target.value }))}
                  style={{ ...inputStyle, resize: 'vertical' }}
                />
              </label>
            </div>

            {/* Feedback message */}
            {claimSaveFeedback && (
              <div style={{
                padding: '0.65rem 0.85rem', borderRadius: '8px', fontSize: '0.78rem',
                color: claimSaveFeedback.startsWith('✓') ? '#22c55e' : '#f87171',
                background: claimSaveFeedback.startsWith('✓') ? 'rgba(34,197,94,0.1)' : 'rgba(248,113,113,0.1)',
                border: claimSaveFeedback.startsWith('✓') ? '1px solid rgba(34,197,94,0.2)' : '1px solid rgba(248,113,113,0.2)',
              }}>
                {claimSaveFeedback}
              </div>
            )}

            {/* Modal Actions */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', marginTop: '0.5rem' }}>
              <button
                type="button"
                onClick={() => { setSelectedClaim(null); setClaimEditForm(null); }}
                style={{
                  background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)',
                  borderRadius: '8px', padding: '0.55rem 1.1rem', color: 'white',
                  cursor: 'pointer', fontSize: '0.78rem', fontWeight: 600,
                }}
              >
                Close
              </button>
              <button
                type="button"
                disabled={savingClaim}
                onClick={handleSaveClaimUpdate}
                style={{
                  background: 'linear-gradient(135deg, var(--gold), #b8941f)',
                  border: 'none', borderRadius: '8px', padding: '0.55rem 1.3rem',
                  color: '#0f172a', cursor: savingClaim ? 'wait' : 'pointer',
                  fontSize: '0.78rem', fontWeight: 800, opacity: savingClaim ? 0.6 : 1,
                }}
              >
                {savingClaim ? 'Saving…' : 'Save Update'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AgentDashboard;
