import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useMutation, gql } from 'urql';
import { useResponsive } from '../lib/useResponsive';

/* ═══════════════════════════════════════════════════════════════════
 *  GRAPHQL MUTATIONS
 * ═══════════════════════════════════════════════════════════════════ */

const UPDATE_POLICY_ISSUANCE = gql`
  mutation UpdatePolicyIssuance(
    $saleId: Int!
    $policyNumber: String
    $policyDocumentUrl: String
    $policyStatus: String
  ) {
    updatePolicySale(input: {
      saleId: $saleId
      policyNumber: $policyNumber
      policyDocumentUrl: $policyDocumentUrl
      policyStatus: $policyStatus
    }) {
      saleId
      amountPaid
      policyNumber
      policyDocumentUrl
      policyStatus
      success
    }
  }
`;

const UPDATE_INSURER_PORTAL = gql`
  mutation UpdateInsurerPortal(
    $insurerId: Int!
    $portalUrl: String
    $portalUsername: String
    $portalNotes: String
  ) {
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

/* ═══════════════════════════════════════════════════════════════════
 *  HELPERS
 * ═══════════════════════════════════════════════════════════════════ */

const WP_REST_BASE = '/wp-json';

export const getReferenceNumber = (sale) => {
  if (!sale) return '—';
  if (sale.referenceNumber) return sale.referenceNumber;
  const numeric = String(sale.id || '').replace(/\D/g, '');
  return numeric ? `REF-${numeric.padStart(6, '0')}` : `REF-${sale.id}`;
};

const toNumericId = (id) => {
  if (/^\d+$/.test(String(id))) return String(id);
  try { return atob(String(id)).split(':').pop(); } catch { return String(id); }
};

const fmtKES = (n) => `KES ${Number(n || 0).toLocaleString('en-KE')}`;

const copyTextToClipboard = async (text) => {
  const clean = String(text ?? '').trim();
  if (!clean) return false;
  if (navigator?.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(clean);
      return true;
    } catch {
      // Fall through to legacy copy
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = clean;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
};

const parseDependants = (dependantsJson) => {
  try {
    const parsed = JSON.parse(dependantsJson || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/* ═══════════════════════════════════════════════════════════════════
 *  COMPONENT: PolicyFulfillmentWorkspace
 *  - Inline Fulfillment Bar + One-Click Copy Card + "Data Entry?"
 *  - Full-Screen "Start Processing" Split-Screen Workspace:
 *      LEFT  = Client Info Copy Card + Post-Issuance Data Entry + PesaPal
 *      RIGHT = Insurer Portal URL / Login Config + Live Portal View / Docked Right-Half Launcher
 * ═══════════════════════════════════════════════════════════════════ */

const PolicyFulfillmentWorkspace = ({
  sale,
  isAdmin = false,
  restHeaders,
  autoOpenSplitScreen = false,
  onSplitScreenClosed,
  onUpdated,
  onPortalConfigSaved,
}) => {
  const { mobile } = useResponsive();
  const fileInputRef = useRef(null);

  const [, execUpdateIssuance] = useMutation(UPDATE_POLICY_ISSUANCE);
  const [, execUpdateInsurerPortal] = useMutation(UPDATE_INSURER_PORTAL);

  const referenceNumber = getReferenceNumber(sale);

  // Split-screen processing state
  const [splitScreenOpen, setSplitScreenOpen] = useState(Boolean(autoOpenSplitScreen));
  // 'split' = Left Client Info + Right Portal Pane | 'docked' = Left-focused + external right-half browser window
  const [rightPaneMode, setRightPaneMode] = useState('split');
  const [iframeKey, setIframeKey] = useState(0);

  // Portal config state
  const [portalUrl, setPortalUrl] = useState(sale.policyInsurerPortalUrl || '');
  const [portalUsername, setPortalUsername] = useState(sale.policyInsurerPortalUsername || '');
  const [portalNotes, setPortalNotes] = useState(sale.policyInsurerPortalNotes || '');
  const [portalDraftUrl, setPortalDraftUrl] = useState(sale.policyInsurerPortalUrl || '');
  const [portalDraftUsername, setPortalDraftUsername] = useState(sale.policyInsurerPortalUsername || '');
  const [portalDraftNotes, setPortalDraftNotes] = useState(sale.policyInsurerPortalNotes || '');
  const [showPortalEditor, setShowPortalEditor] = useState(!sale.policyInsurerPortalUrl);
  const [savingPortal, setSavingPortal] = useState(false);
  const [portalFeedback, setPortalFeedback] = useState(null);
  const [portalLaunched, setPortalLaunched] = useState(false);
  const [popupBlocked, setPopupBlocked] = useState(false);

  // Copy progress tracking per field
  const [copiedFields, setCopiedFields] = useState({});
  const [summaryCopied, setSummaryCopied] = useState(false);
  const [showExtraFields, setShowExtraFields] = useState(false);

  // Post-issuance "Data Entry?" panel state
  const [dataEntryOpen, setDataEntryOpen] = useState(false);
  const [policyNumber, setPolicyNumber] = useState(sale.policyNumber || '');
  const [policyDocumentUrl, setPolicyDocumentUrl] = useState(sale.policyDocumentUrl || '');
  const [policyStatus, setPolicyStatus] = useState(sale.policyStatus || 'unconfirmed');
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [savingIssuance, setSavingIssuance] = useState(false);
  const [payingPesapal, setPayingPesapal] = useState(false);
  const [issuanceFeedback, setIssuanceFeedback] = useState(null);

  // Sync state when a different sale is selected
  useEffect(() => {
    setPortalUrl(sale.policyInsurerPortalUrl || '');
    setPortalUsername(sale.policyInsurerPortalUsername || '');
    setPortalNotes(sale.policyInsurerPortalNotes || '');
    setPortalDraftUrl(sale.policyInsurerPortalUrl || '');
    setPortalDraftUsername(sale.policyInsurerPortalUsername || '');
    setPortalDraftNotes(sale.policyInsurerPortalNotes || '');
    setShowPortalEditor(!sale.policyInsurerPortalUrl);
    setPortalFeedback(null);
    setPortalLaunched(false);
    setPopupBlocked(false);
    setCopiedFields({});
    setSummaryCopied(false);
    setPolicyNumber(sale.policyNumber || '');
    setPolicyDocumentUrl(sale.policyDocumentUrl || '');
    setPolicyStatus(sale.policyStatus || 'unconfirmed');
    setIssuanceFeedback(null);
    setDataEntryOpen(Boolean(sale.policyNumber));
  }, [
    sale.id,
    sale.policyInsurerPortalUrl,
    sale.policyInsurerPortalUsername,
    sale.policyInsurerPortalNotes,
    sale.policyNumber,
    sale.policyDocumentUrl,
    sale.policyStatus,
  ]);

  // Honor autoOpenSplitScreen trigger from parent (e.g. clicking "Start Processing" in table)
  useEffect(() => {
    if (autoOpenSplitScreen) {
      setSplitScreenOpen(true);
      setDataEntryOpen(true);
      setRightPaneMode('split');
    }
  }, [autoOpenSplitScreen, sale.id]);

  // Lock background scroll while full-screen split-screen workspace is open
  useEffect(() => {
    if (!splitScreenOpen) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [splitScreenOpen]);

  const dependants = useMemo(() => parseDependants(sale.dependantsJson), [sale.dependantsJson]);

  // Primary insurer-entry fields displayed in the One-Click Copy Card
  const primaryCopyFields = useMemo(() => [
    { key: 'insuredNames',   label: 'Full Name',          value: sale.insuredNames || '' },
    { key: 'passportNumber', label: 'Passport Number',    value: sale.passportNumber || '' },
    { key: 'insuredDob',     label: 'Date of Birth',      value: sale.insuredDob || '' },
    { key: 'departure',      label: 'Travel Start Date',  value: sale.departure || '' },
    { key: 'returnDate',     label: 'Travel End Date',    value: sale.returnDate || '' },
    { key: 'region',         label: 'Destination',        value: sale.region || '' },
    { key: 'insuredEmail',   label: 'Email',              value: sale.insuredEmail || '' },
    { key: 'insuredPhone',   label: 'Phone Number',       value: sale.insuredPhone || '' },
    {
      key: 'coveragePlan',
      label: 'Coverage Plan',
      value: [sale.policyTitle, sale.days ? `${sale.days} days` : '', sale.passengers > 1 ? `${sale.passengers} pax` : '']
        .filter(Boolean)
        .join(' · '),
    },
  ], [sale]);

  const extraCopyFields = useMemo(() => [
    { key: 'referenceNumber',   label: 'Client Reference #', value: referenceNumber },
    { key: 'nationalId',        label: 'National ID',        value: sale.nationalId || '' },
    { key: 'countryOfOrigin',   label: 'Country of Origin',  value: sale.countryOfOrigin || '' },
    { key: 'insuredOccupation', label: 'Occupation',         value: sale.insuredOccupation || '' },
    { key: 'permanentAddress',  label: 'Permanent Address',  value: sale.permanentAddress || sale.insuredAddress || '' },
    { key: 'postalAddress',     label: 'Postal Address',     value: sale.postalAddress || '' },
    { key: 'travelPurpose',     label: 'Purpose of Travel',  value: sale.travelPurpose || '' },
    { key: 'doctorDetails',     label: 'Doctor / Emergency', value: sale.doctorDetails || '' },
  ].filter(f => Boolean(f.value)), [sale, referenceNumber]);

  const totalPrimaryCopyable = primaryCopyFields.filter(f => Boolean(f.value)).length;
  const copiedPrimaryCount = primaryCopyFields.filter(f => Boolean(f.value) && copiedFields[f.key]).length;

  /* ── Actions ───────────────────────────────────────────────────── */

  const handleCopyField = async (key, value) => {
    if (!value) return;
    const ok = await copyTextToClipboard(value);
    if (ok) {
      setCopiedFields(prev => ({ ...prev, [key]: true }));
    }
  };

  const handleCopySummary = async () => {
    const depBlock = dependants.length > 0
      ? '\nTravelling Dependants:\n' + dependants.map((d, i) =>
          `  ${i + 1}. ${d.fullName || d.name || '—'} | DOB: ${d.dob || '—'} | Passport: ${d.passport || '—'}`
        ).join('\n')
      : '';

    const lines = [
      `Client Reference: ${referenceNumber}`,
      `Insurer: ${sale.policyInsurerName || '—'}`,
      `Coverage Plan: ${sale.policyTitle || '—'}`,
      `Full Name: ${sale.insuredNames || '—'}`,
      `Passport Number: ${sale.passportNumber || '—'}`,
      `Date of Birth: ${sale.insuredDob || '—'}`,
      `Travel Start Date: ${sale.departure || '—'}`,
      `Travel End Date: ${sale.returnDate || '—'}${sale.days ? ` (${sale.days} days)` : ''}`,
      `Destination: ${sale.region || '—'}`,
      `Passengers: ${sale.passengers || 1}`,
      `Email: ${sale.insuredEmail || '—'}`,
      `Phone Number: ${sale.insuredPhone || '—'}`,
      sale.nationalId ? `National ID: ${sale.nationalId}` : null,
      sale.countryOfOrigin ? `Country of Origin: ${sale.countryOfOrigin}` : null,
      sale.insuredOccupation ? `Occupation: ${sale.insuredOccupation}` : null,
      (sale.permanentAddress || sale.insuredAddress) ? `Permanent Address: ${sale.permanentAddress || sale.insuredAddress}` : null,
      sale.postalAddress ? `Postal Address: ${sale.postalAddress}` : null,
      sale.travelPurpose ? `Purpose of Travel: ${sale.travelPurpose}` : null,
      sale.doctorDetails ? `Doctor / Emergency Contact: ${sale.doctorDetails}` : null,
    ].filter(Boolean).join('\n') + depBlock;

    const ok = await copyTextToClipboard(lines);
    if (ok) {
      setSummaryCopied(true);
      setTimeout(() => setSummaryCopied(false), 3000);
    }
  };

  /**
   * Launch insurer portal in a docked right-half browser window so login forms,
   * 2FA, and cross-origin cookies work even when the insurer sends X-Frame-Options: DENY.
   */
  const launchDockedPortalWindow = (targetUrl = portalUrl) => {
    setDataEntryOpen(true);
    setPopupBlocked(false);
    if (!targetUrl) return false;

    const availLeft = typeof window.screen.availLeft === 'number' ? window.screen.availLeft : 0;
    const availTop = typeof window.screen.availTop === 'number' ? window.screen.availTop : 0;
    const availWidth = window.screen.availWidth || window.innerWidth || 1280;
    const availHeight = window.screen.availHeight || window.innerHeight || 800;

    const halfWidth = Math.max(480, Math.floor(availWidth / 2));
    const rightHalfLeft = availLeft + Math.floor(availWidth / 2);

    const features = [
      'popup=yes',
      `left=${rightHalfLeft}`,
      `top=${availTop}`,
      `width=${halfWidth}`,
      `height=${availHeight}`,
      'resizable=yes',
      'scrollbars=yes',
      'status=yes',
    ].join(',');

    const win = window.open(targetUrl, 'tickInsurerPortal', features);
    if (win) {
      win.focus?.();
      setPortalLaunched(true);
      return true;
    }
    setPopupBlocked(true);
    return false;
  };

  /**
   * "Start Processing":
   * Opens the Full-Screen Split-Screen Workspace (Left: Client Info & Data Entry | Right: Insurer Portal)
   * and expands Post-Issuance Data Entry immediately.
   */
  const handleStartProcessing = () => {
    setSplitScreenOpen(true);
    setDataEntryOpen(true);
    setRightPaneMode('split');
    setShowPortalEditor(!portalUrl);
  };

  const handleCloseSplitScreen = () => {
    setSplitScreenOpen(false);
    onSplitScreenClosed?.();
  };

  /**
   * Save insurer portal link + optional login username & notes, then load it in the right pane.
   */
  const handleSavePortalConfig = async (e, andLaunchDocked = false) => {
    e?.preventDefault();
    const cleanedUrl = portalDraftUrl.trim();
    const cleanedUsername = portalDraftUsername.trim();
    const cleanedNotes = portalDraftNotes.trim();

    if (!cleanedUrl) {
      setPortalFeedback({ type: 'error', msg: 'Please enter the insurer portal URL (starting with https://).' });
      return;
    }

    // If user is admin and insurer is linked, persist to database via GraphQL
    if (isAdmin && sale.policyInsurerId > 0) {
      setSavingPortal(true);
      setPortalFeedback(null);
      try {
        const res = await execUpdateInsurerPortal({
          insurerId: parseInt(sale.policyInsurerId, 10),
          portalUrl: cleanedUrl,
          portalUsername: cleanedUsername,
          portalNotes: cleanedNotes,
        });
        if (res.error) throw new Error(res.error.message.replace(/\[GraphQL\]\s?/g, ''));
        const payload = res.data?.maljaniUpdateInsurerPortal;
        if (!payload?.success) throw new Error(payload?.message || 'Could not save portal URL.');

        const savedUrl = payload.portalUrl || cleanedUrl;
        setPortalUrl(savedUrl);
        setPortalUsername(payload.portalUsername || '');
        setPortalNotes(payload.portalNotes || '');
        setShowPortalEditor(false);
        setIframeKey(k => k + 1);
        setPortalFeedback({ type: 'success', msg: 'Portal link saved and loaded. Log in on the right pane or pop out to a docked right-half window.' });
        onPortalConfigSaved?.({
          insurerId: payload.insurerId,
          portalUrl: savedUrl,
          portalUsername: payload.portalUsername,
          portalNotes: payload.portalNotes,
        });

        if (andLaunchDocked) {
          setRightPaneMode('docked');
          launchDockedPortalWindow(savedUrl);
        }
      } catch (err) {
        setPortalFeedback({ type: 'error', msg: err.message || 'Failed to save portal link.' });
      } finally {
        setSavingPortal(false);
      }
      return;
    }

    // Non-admin fallback: use link for the current session right away
    setPortalUrl(cleanedUrl);
    setPortalUsername(cleanedUsername);
    setPortalNotes(cleanedNotes);
    setShowPortalEditor(false);
    setIframeKey(k => k + 1);
    setPortalFeedback({ type: 'success', msg: 'Portal link loaded for this session (ask an admin to save permanently).' });
    if (andLaunchDocked) {
      setRightPaneMode('docked');
      launchDockedPortalWindow(cleanedUrl);
    }
  };

  const handleUploadPdf = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setIssuanceFeedback({ type: 'error', msg: 'Please select a valid PDF certificate file.' });
      return;
    }
    setUploadingPdf(true);
    setIssuanceFeedback(null);
    try {
      const formData = new FormData();
      formData.append('saleId', toNumericId(sale.id));
      formData.append('file', file);

      const hdrs = { ...(restHeaders ? restHeaders() : {}) };
      delete hdrs['Content-Type'];

      const res = await fetch(`${WP_REST_BASE}/maljani/v1/policy-document/upload`, {
        method: 'POST',
        headers: hdrs,
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || `Upload failed (HTTP ${res.status})`);

      setPolicyDocumentUrl(data.url || '');
      setIssuanceFeedback({ type: 'success', msg: `Uploaded "${file.name}" and attached to ${referenceNumber}.` });
      onUpdated?.({ ...sale, policyDocumentUrl: data.url || '' });
    } catch (err) {
      setIssuanceFeedback({ type: 'error', msg: err.message || 'Could not upload PDF certificate.' });
    } finally {
      setUploadingPdf(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const persistIssuance = async (overrideStatus = null) => {
    const numId = parseInt(toNumericId(sale.id), 10);
    const trimmedPolicyNumber = policyNumber.trim();
    const trimmedDocUrl = policyDocumentUrl.trim();
    const nextStatus = overrideStatus || policyStatus;

    const res = await execUpdateIssuance({
      saleId: numId,
      policyNumber: trimmedPolicyNumber,
      policyDocumentUrl: trimmedDocUrl,
      policyStatus: nextStatus,
    });
    if (res.error) throw new Error(res.error.message.replace(/\[GraphQL\]\s?/g, ''));
    const payload = res.data?.updatePolicySale;
    if (!payload?.success) throw new Error('Could not save issuance details.');

    const updatedSale = {
      ...sale,
      policyNumber: payload.policyNumber ?? trimmedPolicyNumber,
      policyDocumentUrl: payload.policyDocumentUrl ?? trimmedDocUrl,
      policyStatus: payload.policyStatus ?? nextStatus,
    };
    onUpdated?.(updatedSale);
    window.dispatchEvent(new CustomEvent('tick:notif:refresh'));
    return updatedSale;
  };

  const handleSaveIssuance = async () => {
    setSavingIssuance(true);
    setIssuanceFeedback(null);
    try {
      await persistIssuance();
      setIssuanceFeedback({
        type: 'success',
        msg: policyNumber.trim()
          ? `Saved official Policy # ${policyNumber.trim()} for ${referenceNumber}.`
          : `Saved updates for ${referenceNumber}.`,
      });
    } catch (err) {
      setIssuanceFeedback({ type: 'error', msg: err.message || 'Could not save issuance details.' });
    } finally {
      setSavingIssuance(false);
    }
  };

  const handlePayInsurerViaPesapal = async () => {
    const trimmedPolicyNumber = policyNumber.trim();
    if (!trimmedPolicyNumber) {
      setDataEntryOpen(true);
      setIssuanceFeedback({
        type: 'error',
        msg: 'Enter the Official Insurer Policy Number retrieved from the insurer portal before initiating PesaPal settlement.',
      });
      return;
    }

    setPayingPesapal(true);
    setIssuanceFeedback(null);
    try {
      const nextStatus = ['unconfirmed', 'pending_review', 'submitted_to_insurer'].includes(policyStatus)
        ? 'approved'
        : policyStatus;
      await persistIssuance(nextStatus);

      const hdrs = { ...(restHeaders ? restHeaders() : {}), 'Content-Type': 'application/json' };
      const res = await fetch(`${WP_REST_BASE}/maljani/v1/initiate-payment`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({
          saleId: toNumericId(sale.id),
          policyNumber: trimmedPolicyNumber,
          referenceNumber,
          callbackUrl: `${window.location.origin}/payment/return`,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || data.message || `PesaPal initiation failed (HTTP ${res.status})`);
      }
      if (data.paymentUrl) {
        window.location.href = data.paymentUrl;
      } else {
        throw new Error('No PesaPal redirect URL was returned.');
      }
    } catch (err) {
      setIssuanceFeedback({ type: 'error', msg: err.message || 'Could not initiate PesaPal payment.' });
      setPayingPesapal(false);
    }
  };

  /* ── Shared Styles ─────────────────────────────────────────────── */

  const cardStyle = {
    background: 'var(--glass-bg, rgba(255,255,255,0.04))',
    border: '1px solid var(--glass-border, rgba(255,255,255,0.09))',
    borderRadius: '14px',
    backdropFilter: 'blur(20px)',
  };

  const inputStyle = {
    background: 'rgba(255,255,255,0.06)',
    border: '1px solid rgba(255,255,255,0.14)',
    borderRadius: '8px',
    padding: '0.52rem 0.8rem',
    color: 'white',
    fontSize: '0.8rem',
    outline: 'none',
    width: '100%',
    colorScheme: 'dark',
  };

  const optionStyle = { backgroundColor: '#0f172a', color: '#fff' };
  const isPaid = sale.paymentStatus === 'confirmed';

  /* ── Reusable Sub-Blocks (shared by inline + split-screen views) ── */

  const renderClientCopyCard = (compact = false) => (
    <div style={{ ...cardStyle, padding: compact ? '0.95rem 1rem' : (mobile ? '1rem' : '1.35rem 1.5rem') }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '0.85rem' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <h4 style={{ fontFamily: 'var(--font-display)', fontSize: compact ? '0.9rem' : '0.98rem', fontWeight: 800, margin: 0, color: '#fff' }}>
              Client Data Copy Card
            </h4>
            <span style={{
              fontSize: '0.66rem', fontWeight: 700, padding: '0.15rem 0.5rem', borderRadius: '999px',
              color: copiedPrimaryCount === totalPrimaryCopyable && totalPrimaryCopyable > 0 ? '#4ade80' : 'var(--gold)',
              background: copiedPrimaryCount === totalPrimaryCopyable && totalPrimaryCopyable > 0 ? 'rgba(34,197,94,0.15)' : 'rgba(246,166,35,0.14)',
            }}>
              {copiedPrimaryCount}/{totalPrimaryCopyable} copied
            </span>
            {Object.keys(copiedFields).length > 0 && (
              <button
                type="button"
                onClick={() => setCopiedFields({})}
                style={{ background: 'none', border: 'none', color: 'var(--text-muted)', fontSize: '0.66rem', textDecoration: 'underline', cursor: 'pointer', padding: 0 }}
              >
                Reset
              </button>
            )}
          </div>
          {!compact && (
            <p style={{ margin: '0.2rem 0 0', fontSize: '0.74rem', color: 'var(--text-muted)' }}>
              Click Copy beside each field to paste into the insurer portal — copied rows stay checked off.
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={handleCopySummary}
          style={{
            background: summaryCopied ? '#22c55e' : 'rgba(246,166,35,0.15)',
            border: summaryCopied ? '1px solid #22c55e' : '1px solid rgba(246,166,35,0.35)',
            color: summaryCopied ? '#052e16' : 'var(--gold)',
            borderRadius: '8px', padding: '0.38rem 0.75rem',
            fontSize: '0.72rem', fontWeight: 800, cursor: 'pointer',
            display: 'inline-flex', alignItems: 'center', gap: '0.35rem', whiteSpace: 'nowrap',
          }}
        >
          {summaryCopied ? '✓ Summary Copied' : '📋 Copy Summary'}
        </button>
      </div>

      {/* Field Rows */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: compact ? (mobile ? '1fr' : 'repeat(2, minmax(0, 1fr))') : (mobile ? '1fr' : 'repeat(3, minmax(0, 1fr))'),
        gap: '0.5rem',
      }}>
        {primaryCopyFields.map(field => {
          const isCopied = Boolean(copiedFields[field.key]);
          const hasValue = Boolean(field.value);
          return (
            <div
              key={field.key}
              style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem',
                padding: compact ? '0.48rem 0.65rem' : '0.6rem 0.75rem', borderRadius: '9px',
                background: isCopied ? 'rgba(34,197,94,0.1)' : 'rgba(255,255,255,0.03)',
                border: isCopied ? '1px solid rgba(34,197,94,0.35)' : '1px solid rgba(255,255,255,0.07)',
                transition: 'all 0.15s',
              }}
            >
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: '0.6rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  {field.label}
                </div>
                <div
                  title={field.value || 'Not provided'}
                  style={{
                    fontSize: compact ? '0.78rem' : '0.82rem', fontWeight: 700,
                    color: hasValue ? '#fff' : '#64748b', marginTop: '0.1rem',
                    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}
                >
                  {field.value || '—'}
                </div>
              </div>
              <button
                type="button"
                disabled={!hasValue}
                onClick={() => handleCopyField(field.key, field.value)}
                style={{
                  flexShrink: 0,
                  background: isCopied ? 'rgba(34,197,94,0.24)' : 'rgba(255,255,255,0.08)',
                  border: isCopied ? '1px solid rgba(34,197,94,0.5)' : '1px solid rgba(255,255,255,0.14)',
                  color: isCopied ? '#4ade80' : (hasValue ? '#e2e8f0' : '#475569'),
                  borderRadius: '6px', padding: '0.26rem 0.52rem',
                  fontSize: '0.66rem', fontWeight: 700, cursor: hasValue ? 'pointer' : 'not-allowed', whiteSpace: 'nowrap',
                }}
              >
                {isCopied ? '✓ Copied' : 'Copy'}
              </button>
            </div>
          );
        })}
      </div>

      {/* Extra Fields + Dependants */}
      {(extraCopyFields.length > 0 || dependants.length > 0) && (
        <div style={{ marginTop: '0.75rem', paddingTop: '0.65rem', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
          <button
            type="button"
            onClick={() => setShowExtraFields(v => !v)}
            style={{
              background: 'none', border: 'none', color: '#93c5fd', cursor: 'pointer',
              fontSize: '0.72rem', fontWeight: 700, padding: 0, display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
            }}
          >
            <span>{showExtraFields ? '▾' : '▸'}</span>
            {showExtraFields ? 'Hide' : 'Show'} Extra Details ({extraCopyFields.length}
            {dependants.length > 0 ? ` + ${dependants.length} dependant${dependants.length > 1 ? 's' : ''}` : ''})
          </button>

          {showExtraFields && (
            <div style={{ marginTop: '0.6rem', display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
              <div style={{ display: 'grid', gridTemplateColumns: compact ? '1fr' : (mobile ? '1fr' : 'repeat(2, minmax(0, 1fr))'), gap: '0.45rem' }}>
                {extraCopyFields.map(field => {
                  const isCopied = Boolean(copiedFields[field.key]);
                  return (
                    <div
                      key={field.key}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem',
                        padding: '0.45rem 0.65rem', borderRadius: '8px',
                        background: isCopied ? 'rgba(34,197,94,0.09)' : 'rgba(255,255,255,0.025)',
                        border: isCopied ? '1px solid rgba(34,197,94,0.32)' : '1px solid rgba(255,255,255,0.06)',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: '0.59rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                          {field.label}
                        </div>
                        <div style={{ fontSize: '0.76rem', fontWeight: 600, color: '#e2e8f0', marginTop: '0.08rem', wordBreak: 'break-word' }}>
                          {field.value}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopyField(field.key, field.value)}
                        style={{
                          flexShrink: 0,
                          background: isCopied ? 'rgba(34,197,94,0.22)' : 'rgba(255,255,255,0.08)',
                          border: isCopied ? '1px solid rgba(34,197,94,0.45)' : '1px solid rgba(255,255,255,0.14)',
                          color: isCopied ? '#4ade80' : '#e2e8f0',
                          borderRadius: '6px', padding: '0.24rem 0.5rem',
                          fontSize: '0.65rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
                        }}
                      >
                        {isCopied ? '✓ Copied' : 'Copy'}
                      </button>
                    </div>
                  );
                })}
              </div>

              {dependants.length > 0 && (
                <div style={{ padding: '0.65rem 0.75rem', borderRadius: '9px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)' }}>
                  <div style={{ fontSize: '0.64rem', fontWeight: 800, color: 'var(--gold)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.45rem' }}>
                    Travelling Dependants ({dependants.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                    {dependants.map((dep, idx) => (
                      <div key={idx} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.4rem', fontSize: '0.74rem' }}>
                        <span style={{ color: 'var(--text-muted)', fontWeight: 700 }}>#{idx + 1}</span>
                        {[
                          { k: `dep_${idx}_name`, lbl: 'Name', val: dep.fullName || dep.name || '' },
                          { k: `dep_${idx}_dob`, lbl: 'DOB', val: dep.dob || '' },
                          { k: `dep_${idx}_pass`, lbl: 'Passport', val: dep.passport || '' },
                        ].filter(d => d.val).map(item => {
                          const isCopied = Boolean(copiedFields[item.k]);
                          return (
                            <button
                              key={item.k}
                              type="button"
                              onClick={() => handleCopyField(item.k, item.val)}
                              style={{
                                background: isCopied ? 'rgba(34,197,94,0.18)' : 'rgba(255,255,255,0.06)',
                                border: isCopied ? '1px solid rgba(34,197,94,0.4)' : '1px solid rgba(255,255,255,0.12)',
                                color: isCopied ? '#4ade80' : '#e2e8f0',
                                borderRadius: '6px', padding: '0.22rem 0.5rem',
                                fontSize: '0.7rem', fontWeight: 600, cursor: 'pointer',
                              }}
                            >
                              {item.lbl}: <strong>{item.val}</strong> {isCopied ? '✓' : '📋'}
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );

  const renderDataEntryPanel = (compact = false) => (
    <div style={{
      ...cardStyle,
      padding: compact ? '1rem' : (mobile ? '1.1rem' : '1.4rem 1.55rem'),
      border: '1px solid rgba(59,130,246,0.34)',
      background: 'linear-gradient(180deg, rgba(30,58,138,0.18), rgba(15,23,42,0.88))',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '0.85rem' }}>
        <div>
          <div style={{ fontSize: '0.63rem', fontWeight: 800, color: '#93c5fd', letterSpacing: '0.1em', textTransform: 'uppercase' }}>
            Post-Issuance Data Entry &amp; PesaPal Settlement
          </div>
          <h4 style={{ fontFamily: 'var(--font-display)', fontSize: compact ? '0.92rem' : '1rem', fontWeight: 800, margin: '0.18rem 0 0', color: '#fff' }}>
            Record Official Insurer Policy # &amp; Settle
          </h4>
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '0.69rem', fontWeight: 700, color: '#cbd5e1', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)', padding: '0.24rem 0.55rem', borderRadius: '7px' }}>
            Ref: <strong style={{ color: 'var(--gold)' }}>{referenceNumber}</strong>
          </span>
          <span style={{ fontSize: '0.69rem', fontWeight: 700, color: '#cbd5e1', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)', padding: '0.24rem 0.55rem', borderRadius: '7px' }}>
            Total: <strong style={{ color: '#fff' }}>{fmtKES(sale.amountPaid)}</strong>
          </span>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: compact ? '1fr' : (mobile ? '1fr' : '1.3fr 1fr'), gap: '0.8rem' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
          <span style={{ fontSize: '0.66rem', fontWeight: 700, color: 'var(--gold)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
            Official Insurer Policy Number *
          </span>
          <input
            type="text"
            value={policyNumber}
            onChange={e => setPolicyNumber(e.target.value)}
            placeholder="Paste policy # issued by insurer (e.g. GA-TRV-2026-00481)"
            style={{
              ...inputStyle,
              border: policyNumber.trim() ? '1px solid rgba(34,197,94,0.45)' : '1px solid rgba(246,166,35,0.5)',
              background: 'rgba(15,23,42,0.75)',
              fontWeight: 700,
            }}
          />
        </label>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
          <span style={{ fontSize: '0.66rem', fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
            Fulfillment Status
          </span>
          <select value={policyStatus} onChange={e => setPolicyStatus(e.target.value)} style={{ ...inputStyle, cursor: 'pointer' }}>
            <option value="unconfirmed" style={optionStyle}>Unpaid / Pending Entry</option>
            <option value="pending_review" style={optionStyle}>In Review / Processing</option>
            <option value="submitted_to_insurer" style={optionStyle}>Submitted to Insurer Portal</option>
            <option value="approved" style={optionStyle}>Issued by Insurer (Approved)</option>
            <option value="verification_ready" style={optionStyle}>Verification Ready</option>
            <option value="active" style={optionStyle}>Active (Paid &amp; Released)</option>
          </select>
        </label>
      </div>

      {/* PDF Certificate Upload or Google Storage Link */}
      <div style={{ marginTop: '0.8rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
        <span style={{ fontSize: '0.66rem', fontWeight: 700, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
          Insurer PDF Certificate (Upload PDF or Paste Storage Link)
        </span>
        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="url"
            value={policyDocumentUrl}
            onChange={e => setPolicyDocumentUrl(e.target.value)}
            placeholder="https://storage.googleapis.com/... or upload PDF →"
            style={{ ...inputStyle, flex: 1, minWidth: 180 }}
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf"
            onChange={handleUploadPdf}
            style={{ display: 'none' }}
          />
          <button
            type="button"
            disabled={uploadingPdf}
            onClick={() => fileInputRef.current?.click()}
            style={{
              background: 'rgba(59,130,246,0.16)', border: '1px solid rgba(59,130,246,0.38)',
              color: '#93c5fd', borderRadius: '8px', padding: '0.5rem 0.8rem',
              fontSize: '0.73rem', fontWeight: 700, cursor: uploadingPdf ? 'wait' : 'pointer', whiteSpace: 'nowrap',
            }}
          >
            {uploadingPdf ? 'Uploading…' : '📎 Upload PDF'}
          </button>
          {policyDocumentUrl && (
            <a
              href={policyDocumentUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                background: 'rgba(34,197,94,0.14)', border: '1px solid rgba(34,197,94,0.3)',
                color: '#86efac', borderRadius: '8px', padding: '0.5rem 0.75rem',
                fontSize: '0.72rem', fontWeight: 700, textDecoration: 'none', whiteSpace: 'nowrap',
              }}
            >
              📄 Preview ↗
            </a>
          )}
        </div>
      </div>

      {issuanceFeedback && (
        <div style={{
          marginTop: '0.75rem', padding: '0.58rem 0.8rem', borderRadius: '8px', fontSize: '0.75rem', fontWeight: 600,
          color: issuanceFeedback.type === 'success' ? '#4ade80' : '#fca5a5',
          background: issuanceFeedback.type === 'success' ? 'rgba(34,197,94,0.1)' : 'rgba(248,113,113,0.12)',
          border: issuanceFeedback.type === 'success' ? '1px solid rgba(34,197,94,0.28)' : '1px solid rgba(248,113,113,0.3)',
        }}>
          {issuanceFeedback.msg}
        </div>
      )}

      <div style={{
        marginTop: '0.95rem', paddingTop: '0.85rem', borderTop: '1px solid rgba(255,255,255,0.08)',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap',
      }}>
        <div style={{ fontSize: '0.71rem', color: 'var(--text-muted)' }}>
          {isPaid ? (
            <span style={{ color: '#4ade80', fontWeight: 700 }}>
              ✓ Paid via PesaPal {sale.paymentReference ? `(Ref: ${sale.paymentReference})` : ''}
            </span>
          ) : (
            <span>
              Links <strong style={{ color: '#fff' }}>{referenceNumber}</strong>
              {policyNumber.trim() ? <> + <strong style={{ color: 'var(--gold)' }}>{policyNumber.trim()}</strong></> : ' (enter Policy # first)'}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={savingIssuance || payingPesapal}
            onClick={handleSaveIssuance}
            style={{
              background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.18)',
              color: '#fff', borderRadius: '8px', padding: '0.52rem 0.9rem',
              fontSize: '0.74rem', fontWeight: 700, cursor: savingIssuance ? 'wait' : 'pointer',
            }}
          >
            {savingIssuance ? 'Saving…' : '💾 Save Policy # & Doc'}
          </button>

          {!isPaid && (
            <button
              type="button"
              disabled={payingPesapal || savingIssuance}
              onClick={handlePayInsurerViaPesapal}
              style={{
                background: policyNumber.trim() ? 'linear-gradient(135deg, #22c55e, #15803d)' : 'rgba(255,255,255,0.08)',
                border: policyNumber.trim() ? 'none' : '1px dashed rgba(246,166,35,0.45)',
                color: policyNumber.trim() ? '#fff' : '#fbbf24',
                borderRadius: '8px', padding: '0.52rem 1.05rem',
                fontSize: '0.75rem', fontWeight: 800, cursor: payingPesapal ? 'wait' : 'pointer',
                display: 'inline-flex', alignItems: 'center', gap: '0.35rem',
              }}
            >
              {payingPesapal ? 'Connecting PesaPal…' : '💳 Pay Insurer via PesaPal'}
            </button>
          )}
        </div>
      </div>
    </div>
  );

  /* ═══════════════════════════════════════════════════════════════
   *  FULL-SCREEN SPLIT-SCREEN PROCESSING WORKSPACE
   *  LEFT: Client Info Copy Card + Data Entry
   *  RIGHT: Insurer Portal Link, Login Helper & Live Portal Viewport
   * ═══════════════════════════════════════════════════════════════ */
  const renderFullSplitScreen = () => {
    const loginIdCopied = Boolean(copiedFields.__portalUsername);
    const isDockedOnly = rightPaneMode === 'docked';

    return (
      <div style={{
        position: 'fixed', inset: 0, zIndex: 10000,
        background: '#060c18', color: '#fff',
        display: 'flex', flexDirection: 'column',
      }}>
        {/* ── TOP COMMAND BAR ── */}
        <div style={{
          minHeight: 56, padding: '0.55rem 1.1rem',
          background: 'rgba(15,23,42,0.96)', borderBottom: '1px solid rgba(246,166,35,0.28)',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.8rem', flexWrap: 'wrap',
          flexShrink: 0,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap', minWidth: 0 }}>
            <span style={{
              fontSize: '0.66rem', fontWeight: 800, letterSpacing: '0.09em', textTransform: 'uppercase',
              color: '#0f172a', background: 'linear-gradient(135deg, var(--gold, #f6a623), #d9820b)',
              padding: '0.24rem 0.65rem', borderRadius: '999px', whiteSpace: 'nowrap',
            }}>
              ⚡ Processing Split-Screen
            </span>
            <span style={{ fontWeight: 800, fontSize: '0.9rem', color: 'var(--gold)' }}>{referenceNumber}</span>
            <span style={{ fontSize: '0.84rem', fontWeight: 700, color: '#fff' }}>{sale.insuredNames || 'Client'}</span>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              · {sale.policyInsurerName || 'Insurer'} ({sale.policyTitle || 'Travel Cover'})
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            {/* Layout mode toggle */}
            <div style={{ display: 'flex', gap: '0.2rem', background: 'rgba(255,255,255,0.06)', padding: '0.2rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.1)' }}>
              <button
                type="button"
                onClick={() => setRightPaneMode('split')}
                style={{
                  background: rightPaneMode === 'split' ? 'var(--gold)' : 'transparent',
                  color: rightPaneMode === 'split' ? '#0f172a' : '#cbd5e1',
                  border: 'none', borderRadius: '6px', padding: '0.32rem 0.68rem',
                  fontSize: '0.71rem', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap',
                }}
              >
                ◫ Split Screen
              </button>
              <button
                type="button"
                onClick={() => {
                  setRightPaneMode('docked');
                  if (portalUrl) launchDockedPortalWindow(portalUrl);
                }}
                style={{
                  background: rightPaneMode === 'docked' ? 'var(--gold)' : 'transparent',
                  color: rightPaneMode === 'docked' ? '#0f172a' : '#cbd5e1',
                  border: 'none', borderRadius: '6px', padding: '0.32rem 0.68rem',
                  fontSize: '0.71rem', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap',
                }}
              >
                ↗ Dock Portal Window
              </button>
            </div>

            <button
              type="button"
              onClick={handleCloseSplitScreen}
              style={{
                background: 'rgba(248,113,113,0.14)', border: '1px solid rgba(248,113,113,0.35)',
                color: '#fca5a5', borderRadius: '8px', padding: '0.38rem 0.85rem',
                fontSize: '0.74rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
              }}
            >
              ✕ Exit Split-Screen
            </button>
          </div>
        </div>

        {/* ── SPLIT BODY: LEFT = CLIENT INFO & DATA ENTRY | RIGHT = INSURER PORTAL ── */}
        <div style={{
          flex: 1, minHeight: 0,
          display: 'grid',
          gridTemplateColumns: (mobile || isDockedOnly) ? '1fr' : 'minmax(420px, 44%) 1fr',
          overflow: 'hidden',
        }}>
          {/* LEFT PANE: Client Info Copy Card + Post-Issuance Data Entry */}
          <div style={{
            overflowY: 'auto',
            padding: '1rem 1.1rem 2rem',
            borderRight: (mobile || isDockedOnly) ? 'none' : '1px solid rgba(255,255,255,0.1)',
            display: 'flex', flexDirection: 'column', gap: '1rem',
            background: '#081021',
          }}>
            {isDockedOnly && (
              <div style={{
                padding: '0.75rem 1rem', borderRadius: '10px',
                background: 'rgba(34,197,94,0.1)', border: '1px solid rgba(34,197,94,0.28)',
                display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap',
                fontSize: '0.75rem', color: '#bbf7d0',
              }}>
                <span>
                  ✓ Docked Right-Half Mode active — snap Tick to the left half of your screen while logging into <strong>{sale.policyInsurerName || 'the insurer portal'}</strong> on the right.
                </span>
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  {portalUrl && (
                    <button
                      type="button"
                      onClick={() => launchDockedPortalWindow(portalUrl)}
                      style={{
                        background: 'var(--gold)', color: '#0f172a', border: 'none',
                        borderRadius: '7px', padding: '0.35rem 0.7rem', fontSize: '0.71rem', fontWeight: 800, cursor: 'pointer',
                      }}
                    >
                      ↗ Focus Portal Window
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setRightPaneMode('split')}
                    style={{
                      background: 'rgba(255,255,255,0.08)', color: '#fff', border: '1px solid rgba(255,255,255,0.16)',
                      borderRadius: '7px', padding: '0.35rem 0.7rem', fontSize: '0.71rem', fontWeight: 700, cursor: 'pointer',
                    }}
                  >
                    Show Right Pane
                  </button>
                </div>
              </div>
            )}

            {renderClientCopyCard(true)}
            {renderDataEntryPanel(true)}
          </div>

          {/* RIGHT PANE: Insurer Portal Address Bar + Login Helper + Live Portal */}
          {!isDockedOnly && (
            <div style={{
              display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden',
              background: '#0b1326',
            }}>
              {/* Portal URL & Login Control Toolbar */}
              <div style={{
                padding: '0.75rem 1rem',
                background: 'rgba(15,23,42,0.95)',
                borderBottom: '1px solid rgba(255,255,255,0.1)',
                display: 'flex', flexDirection: 'column', gap: '0.6rem',
                flexShrink: 0,
              }}>
                {/* Row 1: Portal Title + Quick Actions */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
                    <span style={{ fontSize: '0.95rem' }}>🏦</span>
                    <strong style={{ fontSize: '0.86rem', color: '#fff' }}>
                      {sale.policyInsurerName || 'Insurer'} Portal
                    </strong>
                    {portalUrl ? (
                      <span style={{ fontSize: '0.68rem', color: '#4ade80', background: 'rgba(34,197,94,0.14)', padding: '0.12rem 0.45rem', borderRadius: '999px', fontWeight: 700 }}>
                        Link Ready
                      </span>
                    ) : (
                      <span style={{ fontSize: '0.68rem', color: '#fbbf24', background: 'rgba(245,158,11,0.15)', padding: '0.12rem 0.45rem', borderRadius: '999px', fontWeight: 700 }}>
                        Enter Portal Link
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => setShowPortalEditor(v => !v)}
                      style={{
                        background: showPortalEditor ? 'rgba(246,166,35,0.2)' : 'rgba(255,255,255,0.07)',
                        border: showPortalEditor ? '1px solid rgba(246,166,35,0.5)' : '1px solid rgba(255,255,255,0.15)',
                        color: showPortalEditor ? 'var(--gold)' : '#e2e8f0',
                        borderRadius: '7px', padding: '0.35rem 0.7rem',
                        fontSize: '0.71rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
                      }}
                    >
                      {showPortalEditor ? 'Hide Link Form' : '✎ Change Portal Link'}
                    </button>

                    {portalUrl && (
                      <>
                        <button
                          type="button"
                          onClick={() => setIframeKey(k => k + 1)}
                          title="Reload portal frame"
                          style={{
                            background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.14)',
                            color: '#cbd5e1', borderRadius: '7px', padding: '0.35rem 0.6rem',
                            fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer',
                          }}
                        >
                          ↻
                        </button>
                        <button
                          type="button"
                          onClick={() => launchDockedPortalWindow(portalUrl)}
                          title="Open portal in a real browser window docked on the right half of your screen (bypasses X-Frame-Options & preserves login cookies)"
                          style={{
                            background: 'linear-gradient(135deg, var(--gold, #f6a623), #d9820b)',
                            border: 'none', color: '#0f172a',
                            borderRadius: '7px', padding: '0.36rem 0.8rem',
                            fontSize: '0.72rem', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap',
                          }}
                        >
                          ↗ Pop Out Right-Half (Login)
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Row 2: Quick Login Helper Strip (Portal Login ID + Notes) */}
                {portalUrl && (portalUsername || portalNotes) && !showPortalEditor && (
                  <div style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem', flexWrap: 'wrap',
                    padding: '0.45rem 0.7rem', borderRadius: '8px',
                    background: 'rgba(59,130,246,0.1)', border: '1px solid rgba(59,130,246,0.25)',
                    fontSize: '0.73rem',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', color: '#dbeafe' }}>
                      {portalUsername && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                          <span style={{ color: '#93c5fd', fontWeight: 700 }}>Login ID:</span>
                          <code style={{ background: 'rgba(15,23,42,0.7)', padding: '0.12rem 0.45rem', borderRadius: '5px', color: '#fff', fontWeight: 700 }}>
                            {portalUsername}
                          </code>
                          <button
                            type="button"
                            onClick={() => handleCopyField('__portalUsername', portalUsername)}
                            style={{
                              background: loginIdCopied ? 'rgba(34,197,94,0.25)' : 'rgba(255,255,255,0.1)',
                              border: loginIdCopied ? '1px solid rgba(34,197,94,0.5)' : '1px solid rgba(255,255,255,0.18)',
                              color: loginIdCopied ? '#4ade80' : '#fff',
                              borderRadius: '5px', padding: '0.16rem 0.45rem', fontSize: '0.66rem', fontWeight: 700, cursor: 'pointer',
                            }}
                          >
                            {loginIdCopied ? '✓ Copied' : 'Copy ID'}
                          </button>
                        </span>
                      )}
                      {portalNotes && (
                        <span style={{ color: '#cbd5e1' }}>
                          🧭 {portalNotes}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {/* Collapsible Admin Enter-Portal-Link & Login Info Form */}
                {showPortalEditor && (
                  <form
                    onSubmit={(e) => handleSavePortalConfig(e, false)}
                    style={{
                      padding: '0.85rem', borderRadius: '10px',
                      background: 'rgba(2,6,23,0.7)', border: '1px solid rgba(246,166,35,0.32)',
                      display: 'flex', flexDirection: 'column', gap: '0.65rem',
                    }}
                  >
                    <div style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--gold)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                      Enter {sale.policyInsurerName || 'Insurer'} Portal Link &amp; Login Details
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr' : '1.4fr 1fr', gap: '0.65rem' }}>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                        <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                          Insurer Portal URL *
                        </span>
                        <input
                          type="url"
                          required
                          value={portalDraftUrl}
                          onChange={e => setPortalDraftUrl(e.target.value)}
                          placeholder="https://portal.insurer.com/login"
                          style={inputStyle}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                        <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                          Login Email / Agent Code (Optional)
                        </span>
                        <input
                          type="text"
                          value={portalDraftUsername}
                          onChange={e => setPortalDraftUsername(e.target.value)}
                          placeholder="e.g. ops@tick.co.ke or TIC-042"
                          style={inputStyle}
                        />
                      </label>
                    </div>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                      <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                        Navigation / Login Hints (Optional — never store passwords)
                      </span>
                      <input
                        type="text"
                        value={portalDraftNotes}
                        onChange={e => setPortalDraftNotes(e.target.value)}
                        placeholder="e.g. Go to Travel Insurance → Issue New Certificate"
                        style={inputStyle}
                      />
                    </label>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', flexWrap: 'wrap' }}>
                      {portalUrl && (
                        <button
                          type="button"
                          onClick={() => setShowPortalEditor(false)}
                          style={{
                            background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.14)',
                            color: '#cbd5e1', borderRadius: '7px', padding: '0.45rem 0.8rem',
                            fontSize: '0.73rem', fontWeight: 600, cursor: 'pointer',
                          }}
                        >
                          Cancel
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={savingPortal}
                        style={{
                          background: 'rgba(59,130,246,0.22)', border: '1px solid rgba(59,130,246,0.5)',
                          color: '#93c5fd', borderRadius: '7px', padding: '0.45rem 0.9rem',
                          fontSize: '0.73rem', fontWeight: 800, cursor: savingPortal ? 'wait' : 'pointer',
                        }}
                      >
                        {savingPortal ? 'Saving…' : 'Save & Load Here'}
                      </button>
                      <button
                        type="button"
                        disabled={savingPortal}
                        onClick={(e) => handleSavePortalConfig(e, true)}
                        style={{
                          background: 'linear-gradient(135deg, var(--gold, #f6a623), #d9820b)',
                          border: 'none', color: '#0f172a', borderRadius: '7px', padding: '0.45rem 0.95rem',
                          fontSize: '0.73rem', fontWeight: 800, cursor: savingPortal ? 'wait' : 'pointer',
                        }}
                      >
                        {savingPortal ? 'Saving…' : 'Save & Open Docked Window ↗'}
                      </button>
                    </div>
                  </form>
                )}

                {portalFeedback && (
                  <div style={{
                    padding: '0.48rem 0.75rem', borderRadius: '7px', fontSize: '0.73rem', fontWeight: 600,
                    color: portalFeedback.type === 'success' ? '#4ade80' : '#fca5a5',
                    background: portalFeedback.type === 'success' ? 'rgba(34,197,94,0.1)' : 'rgba(248,113,113,0.12)',
                    border: portalFeedback.type === 'success' ? '1px solid rgba(34,197,94,0.25)' : '1px solid rgba(248,113,113,0.28)',
                  }}>
                    {portalFeedback.msg}
                  </div>
                )}
              </div>

              {/* Right Pane Portal Viewport */}
              {portalUrl ? (
                <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}>
                  {/* Persistent X-Frame-Options / Login Cookie Safety Bar */}
                  <div style={{
                    padding: '0.45rem 0.9rem',
                    background: 'rgba(245,158,11,0.12)',
                    borderBottom: '1px solid rgba(245,158,11,0.28)',
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem', flexWrap: 'wrap',
                    fontSize: '0.72rem', color: '#fef3c7', flexShrink: 0,
                  }}>
                    <span>
                      🔐 <strong>Portal blank or login blocked?</strong> Many insurer sites block iframe embedding &amp; third-party login cookies.
                    </span>
                    <div style={{ display: 'flex', gap: '0.45rem', alignItems: 'center' }}>
                      <button
                        type="button"
                        onClick={() => launchDockedPortalWindow(portalUrl)}
                        style={{
                          background: 'var(--gold)', color: '#0f172a', border: 'none',
                          borderRadius: '6px', padding: '0.26rem 0.65rem',
                          fontSize: '0.7rem', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap',
                        }}
                      >
                        ↗ Open Docked Right-Half
                      </button>
                      <a
                        href={portalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: '#fcd34d', fontWeight: 700, textDecoration: 'underline', whiteSpace: 'nowrap' }}
                      >
                        New Tab ↗
                      </a>
                    </div>
                  </div>

                  {popupBlocked && (
                    <div style={{
                      padding: '0.5rem 0.9rem', background: 'rgba(248,113,113,0.16)',
                      borderBottom: '1px solid rgba(248,113,113,0.35)', fontSize: '0.73rem', color: '#fecaca',
                      display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexShrink: 0,
                    }}>
                      <span>Popup was blocked by your browser. Allow popups for Tick or open directly:</span>
                      <a href={portalUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#fca5a5', fontWeight: 800, textDecoration: 'underline' }}>
                        Open {sale.policyInsurerName || 'Portal'} ↗
                      </a>
                    </div>
                  )}

                  {/* Embedded Portal Frame */}
                  <iframe
                    key={iframeKey}
                    src={portalUrl}
                    title={`${sale.policyInsurerName || 'Insurer'} Portal`}
                    style={{
                      flex: 1, width: '100%', height: '100%', border: 'none',
                      background: '#ffffff',
                    }}
                    referrerPolicy="no-referrer"
                  />
                </div>
              ) : (
                <div style={{
                  flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                  padding: '2rem', textAlign: 'center', color: 'var(--text-muted)',
                }}>
                  <div style={{
                    width: 64, height: 64, borderRadius: '16px',
                    background: 'rgba(246,166,35,0.12)', border: '1px solid rgba(246,166,35,0.3)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1.8rem', marginBottom: '1rem',
                  }}>
                    🏦
                  </div>
                  <h4 style={{ fontFamily: 'var(--font-display)', fontSize: '1.1rem', color: '#fff', margin: '0 0 0.45rem' }}>
                    Enter {sale.policyInsurerName || 'Insurer'} Portal Link Above
                  </h4>
                  <p style={{ maxWidth: 420, fontSize: '0.8rem', lineHeight: 1.6, margin: 0 }}>
                    Paste the insurer&apos;s login portal URL in the form above and click <strong>Save &amp; Load Here</strong> (or <strong>Save &amp; Open Docked Window</strong>) to log in on the right while copying client details from the left.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  /* ═══════════════════════════════════════════════════════════════
   *  INLINE VIEW (Inside Sale Detail Panel)
   * ═══════════════════════════════════════════════════════════════ */
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>

      {/* Full-screen Split-Screen Processing Overlay */}
      {splitScreenOpen && renderFullSplitScreen()}

      {/* 1. Fulfillment Launcher Bar */}
      <div style={{
        ...cardStyle,
        padding: mobile ? '1rem' : '1.25rem 1.5rem',
        border: portalUrl ? '1px solid rgba(246,166,35,0.34)' : '1px solid rgba(245,158,11,0.45)',
        background: portalUrl
          ? 'linear-gradient(135deg, rgba(246,166,35,0.09), rgba(15,23,42,0.78))'
          : 'linear-gradient(135deg, rgba(245,158,11,0.11), rgba(15,23,42,0.82))',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
          <div style={{ minWidth: 220, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.35rem' }}>
              <span style={{
                fontSize: '0.64rem', fontWeight: 800, letterSpacing: '0.1em', textTransform: 'uppercase',
                color: 'var(--gold)', background: 'rgba(246,166,35,0.14)', padding: '0.18rem 0.55rem', borderRadius: '999px',
              }}>
                CRM Fulfillment Workspace
              </span>
              <span style={{
                fontSize: '0.7rem', fontWeight: 700, color: '#cbd5e1',
                background: 'rgba(255,255,255,0.07)', padding: '0.18rem 0.55rem', borderRadius: '6px',
              }}>
                Ref: <strong style={{ color: '#fff' }}>{referenceNumber}</strong>
              </span>
              {sale.policyNumber ? (
                <span style={{
                  fontSize: '0.7rem', fontWeight: 700, color: '#4ade80',
                  background: 'rgba(34,197,94,0.12)', border: '1px solid rgba(34,197,94,0.28)',
                  padding: '0.18rem 0.55rem', borderRadius: '6px',
                }}>
                  Policy #: {sale.policyNumber}
                </span>
              ) : (
                <span style={{
                  fontSize: '0.7rem', fontWeight: 700, color: '#fbbf24',
                  background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.28)',
                  padding: '0.18rem 0.55rem', borderRadius: '6px',
                }}>
                  ⏳ Policy # Awaiting Insurer Issuance
                </span>
              )}
            </div>

            <div style={{ fontSize: '0.94rem', fontWeight: 700, color: '#fff' }}>
              {sale.policyInsurerName || 'Assigned Insurer'} Portal Fulfillment
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
              Click <strong>Start Processing</strong> to open the split-screen workspace — client info &amp; copy card on the left, insurer portal &amp; login on the right.
            </div>
          </div>

          {/* Primary Actions */}
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              onClick={handleStartProcessing}
              style={{
                background: 'linear-gradient(135deg, var(--gold, #f6a623), #d9820b)',
                color: '#0f172a', border: 'none', borderRadius: '10px',
                padding: '0.62rem 1.2rem', fontSize: '0.79rem', fontWeight: 800,
                cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '0.45rem',
                boxShadow: '0 6px 18px rgba(246,166,35,0.28)', whiteSpace: 'nowrap',
              }}
            >
              <span>⚡</span> Start Processing (Split-Screen)
            </button>

            {portalUrl && (
              <button
                type="button"
                onClick={() => launchDockedPortalWindow(portalUrl)}
                style={{
                  background: 'rgba(59,130,246,0.16)', border: '1px solid rgba(59,130,246,0.38)',
                  color: '#93c5fd', borderRadius: '10px', padding: '0.58rem 0.95rem',
                  fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
                }}
              >
                ↗ Open Insurer Portal
              </button>
            )}

            <button
              type="button"
              onClick={() => setDataEntryOpen(v => !v)}
              style={{
                background: dataEntryOpen ? 'rgba(59,130,246,0.22)' : 'rgba(255,255,255,0.07)',
                border: dataEntryOpen ? '1px solid rgba(59,130,246,0.5)' : '1px solid rgba(255,255,255,0.16)',
                color: dataEntryOpen ? '#93c5fd' : '#fff',
                borderRadius: '10px', padding: '0.58rem 0.95rem',
                fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
              }}
            >
              {dataEntryOpen ? '▾' : '▸'} Data Entry?
            </button>
          </div>
        </div>

        {/* Missing Portal URL Warning Banner (Inline) */}
        {!portalUrl && (
          <div style={{
            marginTop: '0.85rem', padding: '0.8rem 0.95rem', borderRadius: '10px',
            background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.35)',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap',
          }}>
            <div style={{ fontSize: '0.77rem', color: '#fef3c7', lineHeight: 1.5, flex: 1, minWidth: 220 }}>
              ⚠️ <strong>No Portal Link Saved for {sale.policyInsurerName || 'this Insurer'}:</strong> Click <strong>Start Processing</strong> to enter the insurer portal link and log in on the right pane.
            </div>
          </div>
        )}

        {/* Portal Notes / Login ID preview when configured */}
        {portalUrl && (portalUsername || portalNotes) && (
          <div style={{
            marginTop: '0.8rem', padding: '0.6rem 0.9rem', borderRadius: '9px',
            background: 'rgba(59,130,246,0.09)', border: '1px solid rgba(59,130,246,0.24)',
            fontSize: '0.75rem', color: '#dbeafe', display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap',
          }}>
            {portalUsername && <span>🔑 <strong style={{ color: '#93c5fd' }}>Login ID:</strong> {portalUsername}</span>}
            {portalNotes && <span>🧭 <strong style={{ color: '#93c5fd' }}>Notes:</strong> {portalNotes}</span>}
          </div>
        )}

        {portalLaunched && !popupBlocked && (
          <div style={{
            marginTop: '0.7rem', padding: '0.5rem 0.85rem', borderRadius: '8px',
            background: 'rgba(34,197,94,0.1)', border: '1px solid rgba(34,197,94,0.25)',
            fontSize: '0.72rem', color: '#86efac',
          }}>
            ✓ Insurer portal launched in a docked right-half browser window (login cookies preserved).
          </div>
        )}
      </div>

      {/* 2. Inline One-Click Client Data Copy Card */}
      {renderClientCopyCard(false)}

      {/* 3. Inline Expandable Post-Issuance "Data Entry?" Panel */}
      {dataEntryOpen && renderDataEntryPanel(false)}
    </div>
  );
};

export default PolicyFulfillmentWorkspace;
