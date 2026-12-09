import { useState, useEffect } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  Receipt,
  Clock,
  BarChart3,
  Settings,
  Landmark,
  Plus,
  X,
  Check,
  Store,
  Pencil,
  Trash2,
  Share2,
  Lock,
  Sparkles,
  AlertTriangle,
  CalendarDays,
  ChevronDown,
  HelpCircle,
  ArrowRight,
} from 'lucide-react';

/* ============================================================
   Helpers
   ============================================================ */

/* Qualified-tip deduction cap under IRC 224 (One Big Beautiful Bill Act).
   Applies to tax years 2025-2028 under current law. Revisit annually. */
const QUALIFIED_TIP_CAP = 25000;
const QUALIFIED_TIP_LAST_YEAR = 2028;

function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function todayStr() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
}

function fmt(n) {
  const num = Number(n) || 0;
  const sign = num < 0 ? '-' : '';
  return `${sign}$${Math.abs(num).toFixed(2)}`;
}

function formatDateLong(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  if (isNaN(d)) return dateStr;
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

function shortDate(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  if (isNaN(d)) return dateStr;
  return d.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' });
}

function monthLabel(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

/* ============================================================
   Core calculation
   ============================================================ */

function calcShift(shift, venue) {
  const isPool = shift.distributionModel === 'points' || (!shift.distributionModel && venue?.distributionModel === 'points');
  return isPool ? calcPoolShift(shift, venue) : calcTipOutShift(shift, venue);
}

function calcTipOutShift(shift, venue) {
  const cash = Number(shift.cashTips) || 0;
  const card = Number(shift.cardTips) || 0;
  // Mandatory service charges / auto-gratuities. Tracked separately because they
  // are NOT "qualified tips" under IRC 224 — a qualified tip must be voluntary,
  // set by the customer, and reducible to zero.
  const autoGrats = Number(shift.autoGrats) || 0;
  const sales = Number(shift.sales) || 0;
  const hours = Number(shift.hours) || 0;
  const wage = Number(shift.wage) || 0;
  const totalTips = cash + card + autoGrats;

  const rules = venue?.tipOutRules || [];
  const tipOuts = rules.map((rule) => {
    const val = Number(rule.value) || 0;
    let amount = 0;
    if (rule.method === 'pctSales') amount = sales * (val / 100);
    else if (rule.method === 'pctTips') amount = totalTips * (val / 100);
    else if (rule.method === 'fixed') amount = val;
    return { ...rule, amount };
  });

  const totalTipOut = tipOuts.reduce((s, t) => s + t.amount, 0);
  const netTips = totalTips - totalTipOut;
  const wagePay = hours * wage;
  const netTakeHome = netTips + wagePay;

  // Tips paid out to other staff are theirs to report, not yours, so tip-out is
  // allocated proportionally across the qualified and non-qualified buckets.
  const qualifiedGross = cash + card;
  const qualifiedRatio = totalTips > 0 ? qualifiedGross / totalTips : 0;
  const qualifiedTips = Math.max(0, netTips * qualifiedRatio);
  const nonQualifiedTips = Math.max(0, netTips - qualifiedTips);

  return {
    model: 'tipout',
    cash,
    card,
    autoGrats,
    sales,
    hours,
    wage,
    totalTips,
    tipOuts,
    totalTipOut,
    netTips,
    qualifiedTips,
    nonQualifiedTips,
    wagePay,
    netTakeHome,
  };
}

function calcPoolShift(shift, venue) {
  const hours = Number(shift.hours) || 0;
  const wage = Number(shift.wage) || 0;
  const poolCash = Number(shift.poolCash) || 0;
  const poolCard = Number(shift.poolCard) || 0;
  const poolAutoGrats = Number(shift.poolAutoGrats) || 0;
  const poolTotal = poolCash + poolCard + poolAutoGrats;

  const myRole = venue?.pointRoles?.find((r) => r.id === shift.myRoleId);
  const myPointsPerHour = Number(myRole?.pointsPerHour) || 0;
  const myPoints = hours * myPointsPerHour;

  const entries = shift.staffEntries || [];
  const rawBreakdown = entries.map((e) => {
    const role = venue?.pointRoles?.find((r) => r.id === e.roleId);
    const pph = Number(role?.pointsPerHour) || 0;
    const entryHours = Number(e.hours) || 0;
    return { ...e, roleName: role?.name || 'Unknown role', hours: entryHours, pointsPerHour: pph, points: entryHours * pph };
  });
  const othersPoints = rawBreakdown.reduce((s, e) => s + e.points, 0);

  const totalPoolPoints = myPoints + othersPoints;
  const valuePerPoint = totalPoolPoints > 0 ? poolTotal / totalPoolPoints : 0;
  const staffBreakdown = rawBreakdown.map((e) => ({ ...e, payout: e.points * valuePerPoint }));
  const myShare = myPoints * valuePerPoint;
  const wagePay = hours * wage;
  const netTakeHome = myShare + wagePay;

  // Your payout is a slice of the whole pool, so it carries the same mix of
  // voluntary tips and service charges the pool did.
  const poolQualifiedRatio = poolTotal > 0 ? (poolCash + poolCard) / poolTotal : 0;
  const qualifiedTips = myShare * poolQualifiedRatio;
  const nonQualifiedTips = Math.max(0, myShare - qualifiedTips);

  // Cash/card aren't attributed here — a shared pool doesn't cleanly say which
  // dollars became "my" cash vs card, so pool shifts sit out of that specific chart.
  return {
    model: 'points',
    cash: 0,
    card: 0,
    sales: 0,
    hours,
    wage,
    myRoleName: myRole?.name || 'Unassigned',
    myPointsPerHour,
    myPoints,
    othersPoints,
    staffBreakdown,
    totalPoolPoints,
    poolCash,
    poolCard,
    poolAutoGrats,
    poolTotal,
    valuePerPoint,
    myShare,
    netTips: myShare,
    totalTips: myShare,
    qualifiedTips,
    nonQualifiedTips,
    autoGrats: 0,
    tipOuts: [],
    totalTipOut: 0,
    wagePay,
    netTakeHome,
  };
}

/* ============================================================
   Export — Filesystem → Share → clipboard → manual copy
   ============================================================ */

/* ============================================================
   Paycheck reconciliation
   ============================================================ */

function calcPaycheckReconciliation(paycheck, shifts, venues) {
  const venue = venues.find((v) => v.id === paycheck.venueId);
  const periodStart = new Date(paycheck.periodStart + 'T00:00:00');
  const periodEnd = new Date(paycheck.periodEnd + 'T00:00:00');

  const relevantShifts = shifts.filter((s) => {
    if (s.venueId !== paycheck.venueId) return false;
    const d = new Date(s.date + 'T00:00:00');
    return d >= periodStart && d <= periodEnd;
  });

  let tracked = 0;
  let poolShiftsInPeriod = 0;
  relevantShifts.forEach((s) => {
    const calc = calcShift(s, venue);
    if (calc.model === 'points') poolShiftsInPeriod += 1;
    else tracked += calc.card;
  });

  return {
    tracked,
    diff: Number(paycheck.amount || 0) - tracked,
    poolShiftsInPeriod,
    shiftCount: relevantShifts.length,
  };
}

function shiftsToCSV(shifts, venues) {
  const header =
    'Date,Venue,Model,Cash Tips,Card Tips,Auto-Grat/Service Charge,Sales,Hours,Wage,Total Tips,Tip-Out,Net Tips,Qualified Tips,Non-Qualified Tips,Wage Pay,Take-Home,Notes';
  const rows = shifts.map((s) => {
    const v = venues.find((x) => x.id === s.venueId);
    const c = calcShift(s, v);
    const notes = `"${(s.notes || '').replace(/"/g, '""')}"`;
    return [
      s.date,
      v?.name || '',
      c.model === 'points' ? 'pool' : 'tipout',
      c.cash.toFixed(2),
      c.card.toFixed(2),
      (c.model === 'points' ? c.poolAutoGrats || 0 : c.autoGrats || 0).toFixed(2),
      c.sales.toFixed(2),
      c.hours,
      c.wage.toFixed(2),
      c.totalTips.toFixed(2),
      c.totalTipOut.toFixed(2),
      c.netTips.toFixed(2),
      (c.qualifiedTips || 0).toFixed(2),
      (c.nonQualifiedTips || 0).toFixed(2),
      c.wagePay.toFixed(2),
      c.netTakeHome.toFixed(2),
      notes,
    ].join(',');
  });
  return [header, ...rows].join('\n');
}

async function exportCSV(csvContent) {
  const filename = `closeout-export-${todayStr()}.csv`;

  if (Capacitor.isNativePlatform()) {
    try {
      const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
      const written = await Filesystem.writeFile({
        path: filename,
        data: csvContent,
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
      });
      try {
        const { Share } = await import('@capacitor/share');
        await Share.share({ title: 'Closeout export', url: written.uri });
        return { status: 'shared' };
      } catch {
        return { status: 'saved', detail: written.uri };
      }
    } catch {
      // fall through
    }
  }

  try {
    await navigator.clipboard.writeText(csvContent);
    return { status: 'copied' };
  } catch {
    return { status: 'manual' };
  }
}

/* ============================================================
   Shareable receipt image (canvas — no external image library needed)
   ============================================================ */

function drawReceiptCanvas(shift, venue) {
  const calc = calcShift(shift, venue);
  const isPool = calc.model === 'points';
  const width = 480;
  const marginX = 28;
  const lineH = 27;

  let estLines = 3; // pool/tipout top block minimum
  if (isPool) {
    estLines += 3;
    if (calc.staffBreakdown.length > 0) estLines += 1 + calc.staffBreakdown.length;
  } else {
    if (calc.tipOuts.length > 0) estLines += 1 + calc.tipOuts.length;
  }
  if (calc.wagePay > 0) estLines += 1;
  if (shift.notes) estLines += 1;

  const height = 130 + estLines * lineH + 90; // generous buffer so nothing clips

  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.width = width + 'px';
  canvas.style.height = height + 'px';
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  ctx.fillStyle = '#eeeae0';
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = '#12140f';
  ctx.fillRect(0, 0, width, 8);
  ctx.fillStyle = '#eeeae0';
  const notchW = 12;
  for (let x = 0; x < width; x += notchW) {
    ctx.beginPath();
    ctx.moveTo(x, 8);
    ctx.lineTo(x + notchW / 2, 0);
    ctx.lineTo(x + notchW, 8);
    ctx.closePath();
    ctx.fill();
  }

  let y = 40;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#1a1812';
  ctx.font = "600 19px Fraunces, Georgia, serif";
  ctx.fillText(venue?.name || 'No venue', width / 2, y);
  y += 22;
  ctx.font = "11px 'IBM Plex Mono', monospace";
  ctx.fillStyle = '#4a4738';
  ctx.fillText(formatDateLong(shift.date), width / 2, y);
  y += 16;

  function dashedRule() {
    ctx.strokeStyle = '#c9c3af';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(marginX, y);
    ctx.lineTo(width - marginX, y);
    ctx.stroke();
    ctx.setLineDash([]);
    y += 18;
  }
  function solidRule() {
    ctx.strokeStyle = '#1a1812';
    ctx.beginPath();
    ctx.moveTo(marginX, y);
    ctx.lineTo(width - marginX, y);
    ctx.stroke();
    y += 16;
  }
  function line(label, amount, opts = {}) {
    ctx.textAlign = 'left';
    ctx.font = opts.bold ? "700 15px 'IBM Plex Sans', sans-serif" : "400 14px 'IBM Plex Sans', sans-serif";
    ctx.fillStyle = opts.color || '#1a1812';
    ctx.fillText(label, marginX, y);
    const labelW = ctx.measureText(label).width;

    ctx.textAlign = 'right';
    ctx.font = opts.bold ? "700 17px 'IBM Plex Mono', monospace" : "500 14px 'IBM Plex Mono', monospace";
    ctx.fillText(amount, width - marginX, y);
    const amountW = ctx.measureText(amount).width;

    const leaderStart = marginX + labelW + 6;
    const leaderEnd = width - marginX - amountW - 6;
    if (leaderEnd > leaderStart && !opts.bold) {
      ctx.strokeStyle = '#c9c3af';
      ctx.setLineDash([1.5, 2.5]);
      ctx.beginPath();
      ctx.moveTo(leaderStart, y - 4);
      ctx.lineTo(leaderEnd, y - 4);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    y += lineH;
  }
  function sectionLabel(text) {
    ctx.textAlign = 'left';
    ctx.font = "700 10.5px 'IBM Plex Sans', sans-serif";
    ctx.fillStyle = '#4a4738';
    ctx.fillText(text.toUpperCase(), marginX, y);
    y += lineH * 0.75;
  }

  dashedRule();

  if (isPool) {
    line('Pool total (cash + card)', fmt(calc.poolTotal));
    line('Total points worked', calc.totalPoolPoints.toFixed(2));
    line('Value per point', fmt(calc.valuePerPoint));
    solidRule();
    line('Your share', fmt(calc.myShare));
  } else {
    line('Cash tips', fmt(calc.cash));
    line('Card tips', fmt(calc.card));
    line('Total tips', fmt(calc.totalTips));
    if (calc.tipOuts.length > 0) {
      sectionLabel('Tip-outs');
      calc.tipOuts.forEach((t) => line(t.role || 'Untitled role', `-${fmt(t.amount)}`, { color: '#7a3030' }));
    }
    solidRule();
    line('Net tips', fmt(calc.netTips));
  }

  if (calc.wagePay > 0) {
    line(`Wages (${calc.hours}h @ ${fmt(calc.wage)})`, fmt(calc.wagePay));
  }

  solidRule();
  line('Take-home', fmt(calc.netTakeHome), { bold: true });

  // Other people's payouts sit below the total: they come out of the pool, not
  // out of your share, so folding them into the running column misreads.
  if (isPool && calc.staffBreakdown.length > 0) {
    sectionLabel("Everyone else's cut");
    calc.staffBreakdown.forEach((s) => line(`${s.roleName} (${s.hours}h)`, fmt(s.payout), { color: '#7e7b6c' }));
  }

  if (shift.notes) {
    y += 4;
    ctx.textAlign = 'center';
    ctx.font = "11px 'IBM Plex Mono', monospace";
    ctx.fillStyle = '#4a4738';
    ctx.fillText(shift.notes, width / 2, y);
    y += lineH * 0.7;
  }

  y += 8;
  ctx.textAlign = 'center';
  ctx.font = "10px 'IBM Plex Mono', monospace";
  ctx.fillStyle = '#8a7548';
  ctx.fillText('C L O S E O U T', width / 2, y);

  return canvas;
}

async function exportReceiptImage(shift, venue) {
  const canvas = drawReceiptCanvas(shift, venue);
  const filename = `closeout-receipt-${shift.date}.png`;

  if (Capacitor.isNativePlatform()) {
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const base64 = dataUrl.split(',')[1];
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      const written = await Filesystem.writeFile({ path: filename, data: base64, directory: Directory.Cache });
      try {
        const { Share } = await import('@capacitor/share');
        await Share.share({ title: 'Closeout receipt', url: written.uri });
        return { status: 'shared' };
      } catch {
        return { status: 'saved' };
      }
    } catch {
      // fall through
    }
  }

  try {
    const dataUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return { status: 'downloaded' };
  } catch {
    return { status: 'failed' };
  }
}

/* ============================================================
   Full backup / restore (JSON — venues, shifts, paychecks)
   ============================================================ */

function buildBackupJSON(venues, shifts, paychecks) {
  return JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), venues, shifts, paychecks }, null, 2);
}

async function exportBackup(venues, shifts, paychecks) {
  const json = buildBackupJSON(venues, shifts, paychecks);
  const filename = `closeout-backup-${todayStr()}.json`;

  if (Capacitor.isNativePlatform()) {
    try {
      const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
      const written = await Filesystem.writeFile({ path: filename, data: json, directory: Directory.Cache, encoding: Encoding.UTF8 });
      try {
        const { Share } = await import('@capacitor/share');
        await Share.share({ title: 'Closeout backup', url: written.uri });
        return { status: 'shared' };
      } catch {
        return { status: 'saved' };
      }
    } catch {
      // fall through
    }
  }

  try {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return { status: 'downloaded' };
  } catch {
    // fall through
  }

  try {
    await navigator.clipboard.writeText(json);
    return { status: 'copied' };
  } catch {
    return { status: 'manual', content: json };
  }
}

async function readBackupFile(file) {
  const text = await file.text();
  const data = JSON.parse(text);
  if (!Array.isArray(data.venues) || !Array.isArray(data.shifts)) {
    throw new Error('Invalid backup file');
  }
  return { venues: data.venues, shifts: data.shifts, paychecks: Array.isArray(data.paychecks) ? data.paychecks : [] };
}

/* ============================================================
   Shift reminders (one-time-reschedule pattern — same as Life Flame)
   ============================================================ */

async function scheduleReminder(hour, minute) {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    const perm = await LocalNotifications.checkPermissions();
    if (perm.display !== 'granted') {
      const req = await LocalNotifications.requestPermissions();
      if (req.display !== 'granted') return false;
    }
    await LocalNotifications.cancel({ notifications: [{ id: 9001 }] });
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    await LocalNotifications.schedule({
      notifications: [{ id: 9001, title: 'Closeout', body: "Don't forget to log tonight's shift", schedule: { at: next } }],
    });
    return true;
  } catch {
    return false;
  }
}

async function cancelReminder() {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    await LocalNotifications.cancel({ notifications: [{ id: 9001 }] });
  } catch {
    // no-op
  }
}

/* ============================================================
   Premium unlock (one-time purchase, via @capgo/native-purchases)
   ============================================================ */

/* Closed-testing premium override.
 *
 * Set at BUILD TIME, not in this file. Vite inlines import.meta.env at build,
 * so a production build compiles this to `false` and the override becomes dead
 * code that gets tree-shaken out. It cannot ship by accident.
 *
 *   npm run build:test   -> reads .env.closedtest, premium forced on
 *   npm run build        -> no env file, premium follows real purchases
 *
 * Never move this back to a hardcoded `true`. That is the version that ships. */
const CLOSED_TEST_PREMIUM_UNLOCK = import.meta.env.VITE_PREMIUM_TEST_UNLOCK === 'true';

const PREMIUM_PRODUCT_ID = 'com.closeout.app.premium_unlock';

async function checkPremiumStatus() {
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const { NativePurchases, PURCHASE_TYPE } = await import('@capgo/native-purchases');
    const { purchases } = await NativePurchases.getPurchases({ productType: PURCHASE_TYPE.INAPP });
    return purchases.some((p) => p.productIdentifier === PREMIUM_PRODUCT_ID);
  } catch {
    return false;
  }
}

async function fetchPremiumProduct() {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const { NativePurchases, PURCHASE_TYPE } = await import('@capgo/native-purchases');
    const { product } = await NativePurchases.getProduct({
      productIdentifier: PREMIUM_PRODUCT_ID,
      productType: PURCHASE_TYPE.INAPP,
    });
    return product;
  } catch {
    return null;
  }
}

async function purchasePremium() {
  if (!Capacitor.isNativePlatform()) return { status: 'unsupported' };
  try {
    const { NativePurchases, PURCHASE_TYPE } = await import('@capgo/native-purchases');
    const { isBillingSupported } = await NativePurchases.isBillingSupported();
    if (!isBillingSupported) return { status: 'unsupported' };
    // autoAcknowledgePurchases defaults to true — deliberately not overriding this,
    // since an unacknowledged purchase auto-refunds within 3 days on Android.
    await NativePurchases.purchaseProduct({
      productIdentifier: PREMIUM_PRODUCT_ID,
      productType: PURCHASE_TYPE.INAPP,
      quantity: 1,
    });
    return { status: 'purchased' };
  } catch (e) {
    const msg = (e && e.message ? String(e.message) : '').toLowerCase();
    if (msg.includes('cancel')) return { status: 'cancelled' };
    return { status: 'error' };
  }
}

async function restorePremiumPurchase() {
  if (!Capacitor.isNativePlatform()) return { status: 'unsupported' };
  try {
    const { NativePurchases } = await import('@capgo/native-purchases');
    await NativePurchases.restorePurchases();
    const unlocked = await checkPremiumStatus();
    return { status: unlocked ? 'restored' : 'none-found' };
  } catch {
    return { status: 'error' };
  }
}

/* ============================================================
   Tutorial
   ============================================================ */

/* Shown once on first launch, and replayable any time from Setup.
   The last step hands off to venue setup rather than just closing —
   the app does nothing until a venue exists, so ending on "Got it"
   would drop people exactly where they started. */
const TOUR_STEPS = [
  {
    icon: Store,
    title: 'Set up your venue once',
    body:
      "Tell Closeout where you work, your hourly wage, and how tips get split — a percentage tip-out to support staff, or a points pool. You only do this once per job, and you can add as many jobs as you need.",
  },
  {
    icon: Plus,
    title: 'Log a shift in about twenty seconds',
    body:
      "At the end of the night, enter your cash, card, and any auto-gratuity. Closeout runs your venue's formula and shows what you actually walked with after tip-out — no mental math at 2am.",
  },
  {
    icon: BarChart3,
    title: 'Watch the patterns show up',
    body:
      "After a couple of weeks the Dashboard starts earning its keep: your real hourly rate, which nights actually pay, and where the month is heading.",
  },
  {
    icon: Landmark,
    title: 'Keep records that hold up',
    body:
      "The Taxes tab separates voluntary tips from service charges, since only voluntary tips count toward the federal tipped-worker deduction. Export any date range to CSV whenever you need it.",
  },
];

function Tour({ onFinish }) {
  const [step, setStep] = useState(0);
  const isLast = step === TOUR_STEPS.length - 1;
  const current = TOUR_STEPS[step];
  const Icon = current.icon;

  return (
    <div className="tour-overlay" role="dialog" aria-modal="true" aria-label="How Closeout works">
      <div className="tour-card">
        <button className="tour-skip" onClick={() => onFinish(false)}>
          Skip
        </button>

        <div className="tour-icon">
          <Icon size={26} />
        </div>

        <div className="tour-step-count">
          Step {step + 1} of {TOUR_STEPS.length}
        </div>
        <h2 className="tour-title">{current.title}</h2>
        <p className="tour-body">{current.body}</p>

        <div className="tour-dots">
          {TOUR_STEPS.map((s, i) => (
            <span key={s.title} className={i === step ? 'on' : ''} />
          ))}
        </div>

        <div className="tour-actions">
          {step > 0 && (
            <button className="btn btn-secondary" onClick={() => setStep(step - 1)}>
              Back
            </button>
          )}
          <button
            className="btn btn-primary"
            style={{ flex: 1 }}
            onClick={() => (isLast ? onFinish(true) : setStep(step + 1))}
          >
            {isLast ? 'Set up my venue' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ============================================================
   Shared components
   ============================================================ */

function EmptyState({ icon, title, desc, actionLabel, onAction }) {
  return (
    <div className="empty-state">
      <div className="icon">{icon}</div>
      <div className="title">{title}</div>
      <div className="desc">{desc}</div>
      {actionLabel && onAction && (
        <button className="btn btn-primary empty-action" onClick={onAction}>
          {actionLabel} <ArrowRight size={15} />
        </button>
      )}
    </div>
  );
}

function UpsellPanel({ title, description, premiumPrice, onPurchase, purchaseState }) {
  return (
    <div className="panel upsell-panel">
      <div className="lock-icon">
        <Lock size={26} />
      </div>
      <div className="panel-title">{title}</div>
      <p>{description}</p>
      <button className="btn btn-primary" onClick={onPurchase} disabled={purchaseState === 'working'}>
        <Sparkles size={15} />
        {purchaseState === 'working' ? 'Processing…' : `Unlock Closeout Premium${premiumPrice ? ` — ${premiumPrice}` : ''}`}
      </button>
      {purchaseState === 'cancelled' && <div className="export-status">Purchase cancelled.</div>}
      {purchaseState === 'error' && (
        <div className="export-status" style={{ color: 'var(--danger)' }}>
          Something went wrong — try again.
        </div>
      )}
      {purchaseState === 'unsupported' && (
        <div className="export-status" style={{ color: 'var(--danger)' }}>
          Purchases aren't available on this build.
        </div>
      )}
    </div>
  );
}

function ReceiptCard({ shift, venue, onDelete, premiumUnlocked, onRequirePremium }) {
  const calc = calcShift(shift, venue);
  const isPool = calc.model === 'points';
  const [shareState, setShareState] = useState(null);

  async function handleShare() {
    if (!premiumUnlocked) {
      onRequirePremium && onRequirePremium();
      return;
    }
    setShareState('working');
    const result = await exportReceiptImage(shift, venue);
    setShareState(result.status);
    setTimeout(() => setShareState(null), 2600);
  }

  return (
    <div className="receipt-wrap">
      <div className="receipt">
        <div className="receipt-head">
          <div className="venue-name">
            {venue?.name || 'No venue'}
            {isPool && <span className="pool-badge">Pool</span>}
          </div>
          <div className="date">{formatDateLong(shift.date)}</div>
        </div>

        {isPool ? (
          <>
            <div className="rline">
              <span className="rlabel">Pool total (cash + card)</span>
              <span className="rleader" />
              <span className="ramount">{fmt(calc.poolTotal)}</span>
            </div>
            <div className="rline">
              <span className="rlabel">Total points worked</span>
              <span className="rleader" />
              <span className="ramount">{calc.totalPoolPoints.toFixed(2)}</span>
            </div>
            <div className="rline">
              <span className="rlabel">Value per point</span>
              <span className="rleader" />
              <span className="ramount">{fmt(calc.valuePerPoint)}</span>
            </div>

            <div className="rline section-label">
              <span className="rlabel">Your points</span>
            </div>
            <div className="rline">
              <span className="rlabel">
                {calc.myRoleName} ({calc.hours}h @ {calc.myPointsPerHour} pts/hr)
              </span>
              <span className="rleader" />
              <span className="ramount">{calc.myPoints.toFixed(2)}</span>
            </div>

            <hr className="rrule" />

            <div className="rline">
              <span className="rlabel">Your share</span>
              <span className="rleader" />
              <span className="ramount">{fmt(calc.myShare)}</span>
            </div>

          </>
        ) : (
          <>
            <div className="rline">
              <span className="rlabel">Cash tips</span>
              <span className="rleader" />
              <span className="ramount">{fmt(calc.cash)}</span>
            </div>
            <div className="rline">
              <span className="rlabel">Card tips</span>
              <span className="rleader" />
              <span className="ramount">{fmt(calc.card)}</span>
            </div>
            <div className="rline">
              <span className="rlabel">Total tips</span>
              <span className="rleader" />
              <span className="ramount">{fmt(calc.totalTips)}</span>
            </div>

            {calc.tipOuts.length > 0 && (
              <>
                <div className="rline section-label">
                  <span className="rlabel">Tip-outs</span>
                </div>
                {calc.tipOuts.map((t) => (
                  <div className="rline deduction" key={t.id}>
                    <span className="rlabel">{t.role || 'Untitled role'}</span>
                    <span className="rleader" />
                    <span className="ramount">-{fmt(t.amount)}</span>
                  </div>
                ))}
              </>
            )}

            <hr className="rrule" />

            <div className="rline">
              <span className="rlabel">Net tips</span>
              <span className="rleader" />
              <span className="ramount">{fmt(calc.netTips)}</span>
            </div>
          </>
        )}

        {calc.wagePay > 0 && (
          <div className="rline">
            <span className="rlabel">
              Wages ({calc.hours}h @ {fmt(calc.wage)})
            </span>
            <span className="rleader" />
            <span className="ramount">{fmt(calc.wagePay)}</span>
          </div>
        )}

        <hr className="rrule" />

        <div className="rline total">
          <span className="rlabel">Take-home</span>
          <span className="rleader" />
          <span className="ramount">{fmt(calc.netTakeHome)}</span>
        </div>

        {isPool && calc.staffBreakdown.length > 0 && (
          <>
            <div className="rline section-label" style={{ marginTop: 12 }}>
              <span className="rlabel">Everyone else's cut</span>
            </div>
            <div className="receipt-note">Paid from the same pool. Not deducted from your share.</div>
            {calc.staffBreakdown.map((s) => (
              <div className="rline muted" key={s.id}>
                <span className="rlabel">
                  {s.roleName} ({s.hours}h @ {s.pointsPerHour} pts/hr)
                </span>
                <span className="rleader" />
                <span className="ramount">{fmt(s.payout)}</span>
              </div>
            ))}
          </>
        )}

        {shift.notes ? <div className="receipt-foot">{shift.notes}</div> : null}
        <div className="receipt-tag">Closeout</div>
      </div>

      <div className="receipt-actions">
        <button onClick={handleShare} disabled={shareState === 'working'}>
          {premiumUnlocked ? <Share2 size={13} /> : <Lock size={13} />}
          {shareState === 'working' ? 'Preparing…' : premiumUnlocked ? 'Share image' : 'Share image (Premium)'}
        </button>
        {onDelete && (
          <button onClick={onDelete}>
            <Trash2 size={13} /> Delete
          </button>
        )}
      </div>
      {shareState && shareState !== 'working' && (
        <div className="export-status" style={{ marginTop: -4 }}>
          {shareState === 'shared' && 'Sent to share sheet.'}
          {shareState === 'saved' && 'Saved to device.'}
          {shareState === 'downloaded' && 'Image downloaded.'}
          {shareState === 'failed' && "Couldn't generate the image."}
        </div>
      )}
    </div>
  );
}

/* ============================================================
   Setup — venues & tip-out formulas
   ============================================================ */

function RuleRow({ rule, onChange, onRemove }) {
  return (
    <div className="rule-row">
      <input
        type="text"
        placeholder="Role (e.g. Busser)"
        value={rule.role}
        onChange={(e) => onChange({ ...rule, role: e.target.value })}
      />
      <select value={rule.method} onChange={(e) => onChange({ ...rule, method: e.target.value })}>
        <option value="pctTips">% of tips</option>
        <option value="pctSales">% of sales</option>
        <option value="fixed">Flat $</option>
      </select>
      <input
        type="number"
        inputMode="decimal"
        placeholder={rule.method === 'fixed' ? '$' : '%'}
        value={rule.value}
        onChange={(e) => onChange({ ...rule, value: e.target.value })}
      />
      <button className="remove-rule" onClick={onRemove} aria-label="Remove role">
        <X size={16} />
      </button>
    </div>
  );
}

function PointRoleRow({ role, onChange, onRemove }) {
  return (
    <div className="rule-row">
      <input
        type="text"
        placeholder="Role (e.g. Bartender)"
        value={role.name}
        onChange={(e) => onChange({ ...role, name: e.target.value })}
      />
      <input
        type="number"
        inputMode="decimal"
        placeholder="pts/hr"
        value={role.pointsPerHour}
        onChange={(e) => onChange({ ...role, pointsPerHour: e.target.value })}
      />
      <button className="remove-rule" onClick={onRemove} aria-label="Remove role">
        <X size={16} />
      </button>
    </div>
  );
}

const US_STATES = [
  { abbr: 'AL', name: 'Alabama' },
  { abbr: 'AK', name: 'Alaska' },
  { abbr: 'AZ', name: 'Arizona' },
  { abbr: 'AR', name: 'Arkansas' },
  { abbr: 'CA', name: 'California' },
  { abbr: 'CO', name: 'Colorado' },
  { abbr: 'CT', name: 'Connecticut' },
  { abbr: 'DE', name: 'Delaware' },
  { abbr: 'DC', name: 'District of Columbia' },
  { abbr: 'FL', name: 'Florida' },
  { abbr: 'GA', name: 'Georgia' },
  { abbr: 'HI', name: 'Hawaii' },
  { abbr: 'ID', name: 'Idaho' },
  { abbr: 'IL', name: 'Illinois' },
  { abbr: 'IN', name: 'Indiana' },
  { abbr: 'IA', name: 'Iowa' },
  { abbr: 'KS', name: 'Kansas' },
  { abbr: 'KY', name: 'Kentucky' },
  { abbr: 'LA', name: 'Louisiana' },
  { abbr: 'ME', name: 'Maine' },
  { abbr: 'MD', name: 'Maryland' },
  { abbr: 'MA', name: 'Massachusetts' },
  { abbr: 'MI', name: 'Michigan' },
  { abbr: 'MN', name: 'Minnesota' },
  { abbr: 'MS', name: 'Mississippi' },
  { abbr: 'MO', name: 'Missouri' },
  { abbr: 'MT', name: 'Montana' },
  { abbr: 'NE', name: 'Nebraska' },
  { abbr: 'NV', name: 'Nevada' },
  { abbr: 'NH', name: 'New Hampshire' },
  { abbr: 'NJ', name: 'New Jersey' },
  { abbr: 'NM', name: 'New Mexico' },
  { abbr: 'NY', name: 'New York' },
  { abbr: 'NC', name: 'North Carolina' },
  { abbr: 'ND', name: 'North Dakota' },
  { abbr: 'OH', name: 'Ohio' },
  { abbr: 'OK', name: 'Oklahoma' },
  { abbr: 'OR', name: 'Oregon' },
  { abbr: 'PA', name: 'Pennsylvania' },
  { abbr: 'RI', name: 'Rhode Island' },
  { abbr: 'SC', name: 'South Carolina' },
  { abbr: 'SD', name: 'South Dakota' },
  { abbr: 'TN', name: 'Tennessee' },
  { abbr: 'TX', name: 'Texas' },
  { abbr: 'UT', name: 'Utah' },
  { abbr: 'VT', name: 'Vermont' },
  { abbr: 'VA', name: 'Virginia' },
  { abbr: 'WA', name: 'Washington' },
  { abbr: 'WV', name: 'West Virginia' },
  { abbr: 'WI', name: 'Wisconsin' },
  { abbr: 'WY', name: 'Wyoming' },
];

function VenueForm({ initial, onSave, onCancel }) {
  const [name, setName] = useState(initial?.name || '');
  const [wage, setWage] = useState(initial?.wage ?? '');
  const [state, setState] = useState(initial?.state || '');
  const [distributionModel, setDistributionModel] = useState(initial?.distributionModel || 'tipout');
  const [rules, setRules] = useState(initial?.tipOutRules?.length ? initial.tipOutRules : []);
  const [pointRoles, setPointRoles] = useState(initial?.pointRoles?.length ? initial.pointRoles : []);
  const [myPointRoleId, setMyPointRoleId] = useState(initial?.myPointRoleId || '');

  function addRule() {
    setRules([...rules, { id: uid(), role: '', method: 'pctTips', value: '' }]);
  }
  function updateRule(idx, updated) {
    setRules(rules.map((r, i) => (i === idx ? updated : r)));
  }
  function removeRule(idx) {
    setRules(rules.filter((_, i) => i !== idx));
  }

  function addPointRole() {
    setPointRoles([...pointRoles, { id: uid(), name: '', pointsPerHour: '' }]);
  }
  function updatePointRole(idx, updated) {
    setPointRoles(pointRoles.map((r, i) => (i === idx ? updated : r)));
  }
  function removePointRole(idx) {
    const removedId = pointRoles[idx]?.id;
    setPointRoles(pointRoles.filter((_, i) => i !== idx));
    if (removedId === myPointRoleId) setMyPointRoleId('');
  }

  function handleSave() {
    if (!name.trim()) return;
    const cleanPointRoles = pointRoles.filter((r) => r.name.trim());
    onSave({
      id: initial?.id || uid(),
      name: name.trim(),
      wage: Number(wage) || 0,
      state: state.trim().toUpperCase(),
      distributionModel,
      tipOutRules: distributionModel === 'tipout' ? rules.filter((r) => r.role.trim()) : [],
      pointRoles: distributionModel === 'points' ? cleanPointRoles : [],
      myPointRoleId: distributionModel === 'points' ? myPointRoleId : '',
    });
  }

  return (
    <div className="panel">
      <div className="field">
        <label>Venue name</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. The Wharf Steakhouse"
        />
      </div>

      <div className="field-row">
        <div className="field">
          <label>Base hourly wage</label>
          <div className="dollar-input">
            <span>$</span>
            <input type="number" inputMode="decimal" value={wage} onChange={(e) => setWage(e.target.value)} placeholder="0.00" />
          </div>
        </div>
        <div className="field">
          <label>State</label>
          <select value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Select state</option>
            {US_STATES.map((s) => (
              <option key={s.abbr} value={s.abbr}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="field">
        <label>How tips get split here</label>
        <div className="model-toggle">
          <button
            type="button"
            className={distributionModel === 'tipout' ? 'selected' : ''}
            onClick={() => setDistributionModel('tipout')}
          >
            I keep my tips, tip out a %
          </button>
          <button
            type="button"
            className={distributionModel === 'points' ? 'selected' : ''}
            onClick={() => setDistributionModel('points')}
          >
            Shared points pool
          </button>
        </div>
      </div>

      {distributionModel === 'tipout' && (
        <div className="field">
          <label>Tip-out formula</label>
          {rules.map((r, i) => (
            <RuleRow key={r.id} rule={r} onChange={(u) => updateRule(i, u)} onRemove={() => removeRule(i)} />
          ))}
          <button className="btn btn-secondary" onClick={addRule} style={{ marginTop: rules.length ? 4 : 0 }}>
            <Plus size={15} /> Add tip-out role
          </button>
          <div className="field-hint">No fixed formula at your venue? Skip this — you can still log shifts without one.</div>
        </div>
      )}

      {distributionModel === 'points' && (
        <div className="field">
          <label>Point values by role</label>
          {pointRoles.map((r, i) => (
            <PointRoleRow key={r.id} role={r} onChange={(u) => updatePointRole(i, u)} onRemove={() => removePointRole(i)} />
          ))}
          <button className="btn btn-secondary" onClick={addPointRole} style={{ marginTop: pointRoles.length ? 4 : 0 }}>
            <Plus size={15} /> Add role
          </button>
          <div className="field-hint">
            Each shift, points × hours worked (yours and everyone sharing the pool) determines each person's cut of the total tips.
          </div>

          {pointRoles.filter((r) => r.name.trim()).length > 0 && (
            <div style={{ marginTop: 14 }}>
              <label>Your role here</label>
              <select value={myPointRoleId} onChange={(e) => setMyPointRoleId(e.target.value)}>
                <option value="">Select your role</option>
                {pointRoles
                  .filter((r) => r.name.trim())
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.pointsPerHour || 0} pts/hr)
                    </option>
                  ))}
              </select>
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
        <button className="btn btn-primary" onClick={handleSave}>
          Save venue
        </button>
        {onCancel && (
          <button className="btn btn-secondary" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}

function Setup({
  venues,
  onAddVenue,
  onUpdateVenue,
  onDeleteVenue,
  defaultVenueId,
  onSetDefault,
  remindersEnabled,
  reminderTime,
  onToggleReminders,
  onChangeReminderTime,
  onExportBackup,
  onImportBackup,
  onResetData,
  onReplayTour,
  premiumUnlocked,
  premiumPrice,
  onPurchase,
  onRestore,
  purchaseState,
  restoreState,
}) {
  const [showForm, setShowForm] = useState(venues.length === 0);
  const [editingVenue, setEditingVenue] = useState(null);
  const [backupState, setBackupState] = useState(null);
  const [importState, setImportState] = useState(null);
  const [resetArmed, setResetArmed] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');

  function handleSave(v) {
    if (editingVenue) {
      onUpdateVenue(v);
    } else {
      onAddVenue(v);
    }
    setEditingVenue(null);
    setShowForm(false);
  }

  async function handleBackup() {
    setBackupState('working');
    const result = await onExportBackup();
    setBackupState(result.status);
    setTimeout(() => setBackupState(null), 2800);
  }

  function handleImportChange(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    onImportBackup(file)
      .then(() => setImportState('ok'))
      .catch(() => setImportState('error'));
    e.target.value = '';
    setTimeout(() => setImportState(null), 3000);
  }

  return (
    <div>
      <h1 className="screen-title">Setup</h1>
      <p className="screen-subtitle">Your venues and their tip-out formulas.</p>

      {venues.map((v) => (
        <div className="venue-card" key={v.id}>
          <div className="venue-card-head">
            <span className="name">{v.name}</span>
            {v.id === defaultVenueId && <span className="default-tag">Default</span>}
          </div>
          <div className="field-hint">
            {v.wage ? `${fmt(v.wage)}/hr` : 'No base wage set'}
            {v.state ? ` · ${v.state}` : ''}
            {v.distributionModel === 'points'
              ? ` · points pool, ${v.pointRoles?.length || 0} role${v.pointRoles?.length !== 1 ? 's' : ''}${
                  v.myPointRoleId ? ` · you're ${v.pointRoles?.find((r) => r.id === v.myPointRoleId)?.name || '—'}` : ' · your role not set'
                }`
              : v.tipOutRules?.length > 0
              ? ` · ${v.tipOutRules.length} tip-out rule${v.tipOutRules.length > 1 ? 's' : ''}`
              : ' · no tip-out formula'}
          </div>
          <div style={{ display: 'flex', gap: 4, marginTop: 8 }}>
            <button
              className="btn-danger-ghost"
              style={{ color: 'var(--brass)' }}
              onClick={() => {
                setEditingVenue(v);
                setShowForm(true);
              }}
            >
              <Pencil size={12} /> Edit
            </button>
            {v.id !== defaultVenueId && (
              <button className="btn-danger-ghost" style={{ color: 'var(--text-secondary)' }} onClick={() => onSetDefault(v.id)}>
                Set default
              </button>
            )}
            <button className="btn-danger-ghost" onClick={() => onDeleteVenue(v.id)}>
              <Trash2 size={12} /> Delete
            </button>
          </div>
        </div>
      ))}

      {showForm ? (
        <VenueForm
          initial={editingVenue}
          onSave={handleSave}
          onCancel={
            venues.length > 0
              ? () => {
                  setShowForm(false);
                  setEditingVenue(null);
                }
              : null
          }
        />
      ) : (
        <button className="btn btn-secondary" onClick={() => setShowForm(true)}>
          <Plus size={16} /> Add another venue
        </button>
      )}

      <div className="panel" style={{ marginTop: 24 }}>
        <div className="panel-title">
          Premium
          {premiumUnlocked && (
            <span className="premium-badge">
              <Sparkles size={10} /> Unlocked
            </span>
          )}
        </div>
        {CLOSED_TEST_PREMIUM_UNLOCK && (
          <div className="dev-warning">
            <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>
              TEST BUILD: premium is unlocked for everyone on this install, and no purchase was made. This build came
              from <code>npm run build:test</code>. A release build made with <code>npm run build</code> turns this off
              automatically — if you are seeing this on a Play Store install, the wrong bundle was uploaded.
            </span>
          </div>
        )}
        {premiumUnlocked ? (
          <div className="field-hint">
            Forecasting, day-of-week trends, cash vs. card, best/slowest shift, the full Taxes tab, receipt image sharing, and reminders are all unlocked.
          </div>
        ) : (
          <>
            <div className="field-hint" style={{ marginBottom: 14 }}>
              One-time unlock covers Dashboard insights, the Taxes tab, receipt image sharing, and reminders. Shift logging, history, and backup stay free forever.
            </div>
            <button className="btn btn-primary" onClick={onPurchase} disabled={purchaseState === 'working'}>
              <Sparkles size={15} />
              {purchaseState === 'working' ? 'Processing…' : `Unlock Premium${premiumPrice ? ` — ${premiumPrice}` : ''}`}
            </button>
            {purchaseState === 'cancelled' && <div className="export-status">Purchase cancelled.</div>}
            {purchaseState === 'error' && (
              <div className="export-status" style={{ color: 'var(--danger)' }}>
                Something went wrong — try again.
              </div>
            )}
            {purchaseState === 'unsupported' && (
              <div className="export-status" style={{ color: 'var(--danger)' }}>
                Purchases aren't available on this build.
              </div>
            )}
          </>
        )}
        <button
          className="btn btn-secondary"
          onClick={onRestore}
          disabled={restoreState === 'working'}
          style={{ marginTop: 10 }}
        >
          {restoreState === 'working' ? 'Checking…' : 'Restore purchase'}
        </button>
        {restoreState === 'restored' && <div className="export-status">Premium restored.</div>}
        {restoreState === 'none-found' && <div className="export-status">No previous purchase found on this account.</div>}
        {restoreState === 'error' && <div className="export-status" style={{ color: 'var(--danger)' }}>Couldn't check for a previous purchase.</div>}
      </div>

      <div className="panel">
        <div className="panel-title">Reminders</div>
        {!premiumUnlocked ? (
          <UpsellPanel
            title="Never miss logging a shift"
            description="A daily nudge if you haven't logged yet — part of Closeout Premium."
            premiumPrice={premiumPrice}
            onPurchase={onPurchase}
            purchaseState={purchaseState}
          />
        ) : (
          <>
            <div className="switch-row">
              <div>
                <div className="switch-label">Remind me to log a shift</div>
                <div className="switch-sub">A daily nudge if you haven't logged yet</div>
              </div>
              <button
                className={`switch ${remindersEnabled ? 'on' : ''}`}
                onClick={() => onToggleReminders(!remindersEnabled)}
                aria-label="Toggle shift reminders"
              />
            </div>
            {remindersEnabled && (
              <div className="field" style={{ marginTop: 12, marginBottom: 0 }}>
                <label>Reminder time</label>
                <input type="time" value={reminderTime} onChange={(e) => onChangeReminderTime(e.target.value)} />
              </div>
            )}
            <div className="field-hint" style={{ marginTop: 10 }}>
              Only takes effect once this is wrapped in Capacitor and running on a device — there's no notification system in a browser preview.
            </div>
          </>
        )}
      </div>

      <div className="panel">
        <div className="panel-title">Backup &amp; restore</div>
        <div className="field-hint" style={{ marginBottom: 12 }}>
          No cloud sync yet, so this is what protects your data if you switch phones. Covers venues, tip-out and points formulas, and every shift.
        </div>
        <div style={{ display: 'flex', gap: 10, marginBottom: backupState ? 8 : 0 }}>
          <button className="btn btn-secondary" onClick={handleBackup} disabled={backupState === 'working'}>
            <Share2 size={15} /> {backupState === 'working' ? 'Preparing…' : 'Export backup'}
          </button>
          <button className="btn btn-secondary file-import-btn" type="button">
            <Plus size={15} /> Restore from file
            <input type="file" accept="application/json" onChange={handleImportChange} />
          </button>
        </div>
        {backupState && backupState !== 'working' && (
          <div className="export-status">
            {backupState === 'shared' && 'Sent to share sheet.'}
            {backupState === 'saved' && 'Saved to device.'}
            {backupState === 'downloaded' && 'Backup file downloaded.'}
            {backupState === 'copied' && 'Copied to clipboard.'}
          </div>
        )}
        {importState === 'ok' && <div className="export-status">Restored — venues and shifts are back.</div>}
        {importState === 'error' && <div className="export-status" style={{ color: 'var(--danger)' }}>That file didn't look like a Closeout backup.</div>}
      </div>

      <div className="panel">
        <div className="panel-title">How Closeout works</div>
        <div className="field-hint" style={{ marginBottom: 12 }}>
          A quick walkthrough of venue setup, logging a shift, and what the Taxes tab is for.
        </div>
        <button className="btn btn-secondary" onClick={onReplayTour}>
          <HelpCircle size={15} /> Show me again
        </button>
      </div>

      <div className="panel danger-panel">
        <div className="panel-title">Reset all data</div>
        <div className="field-hint" style={{ marginBottom: 12 }}>
          Deletes every shift, venue, and paycheck on this device. There's no cloud copy and no undo — export a backup
          first if there's anything here you want to keep.
        </div>

        {!resetArmed ? (
          <button className="btn btn-danger" onClick={() => setResetArmed(true)}>
            <Trash2 size={15} /> Reset all data
          </button>
        ) : (
          <>
            <div className="field" style={{ marginBottom: 12 }}>
              <label>Type DELETE to confirm</label>
              <input
                type="text"
                value={resetConfirmText}
                onChange={(e) => setResetConfirmText(e.target.value)}
                placeholder="DELETE"
                autoCapitalize="characters"
                autoCorrect="off"
              />
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                className="btn btn-danger"
                disabled={resetConfirmText.trim().toUpperCase() !== 'DELETE'}
                onClick={() => {
                  onResetData();
                  setResetArmed(false);
                  setResetConfirmText('');
                }}
              >
                <Trash2 size={15} /> Delete everything
              </button>
              <button
                className="btn btn-secondary"
                onClick={() => {
                  setResetArmed(false);
                  setResetConfirmText('');
                }}
              >
                Cancel
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* ============================================================
   Log a shift
   ============================================================ */

function LogShift({ venues, defaultVenueId, onSave, premiumUnlocked, onRequirePremium, onGoToSetup }) {
  const [venueId, setVenueId] = useState(defaultVenueId || venues[0]?.id || '');
  const [date, setDate] = useState(todayStr());
  const [cashTips, setCashTips] = useState('');
  const [cardTips, setCardTips] = useState('');
  const [autoGrats, setAutoGrats] = useState('');
  const [sales, setSales] = useState('');
  const [hours, setHours] = useState('');
  const [notes, setNotes] = useState('');
  const [poolCash, setPoolCash] = useState('');
  const [poolCard, setPoolCard] = useState('');
  const [poolAutoGrats, setPoolAutoGrats] = useState('');
  const [staffEntries, setStaffEntries] = useState([]);
  const [savedFlash, setSavedFlash] = useState(false);

  useEffect(() => {
    if (!venueId && venues.length > 0) setVenueId(defaultVenueId || venues[0].id);
  }, [venues, defaultVenueId, venueId]);

  if (venues.length === 0) {
    return (
      <EmptyState
        icon={<Store size={30} />}
        title="Add a venue first"
        desc="Closeout needs to know where you work and how tips get split before it can total a shift. Takes about a minute."
        actionLabel="Go to Setup"
        onAction={onGoToSetup}
      />
    );
  }

  const venue = venues.find((v) => v.id === venueId);
  const isPool = venue?.distributionModel === 'points';
  const needsSales = !isPool && venue?.tipOutRules?.some((r) => r.method === 'pctSales');
  const wage = venue?.wage || 0;

  function addStaffEntry() {
    setStaffEntries([...staffEntries, { id: uid(), roleId: venue?.pointRoles?.[0]?.id || '', hours: '' }]);
  }
  function updateStaffEntry(idx, updated) {
    setStaffEntries(staffEntries.map((e, i) => (i === idx ? updated : e)));
  }
  function removeStaffEntry(idx) {
    setStaffEntries(staffEntries.filter((_, i) => i !== idx));
  }

  function resetFields() {
    setCashTips('');
    setCardTips('');
    setAutoGrats('');
    setSales('');
    setHours('');
    setNotes('');
    setPoolCash('');
    setPoolCard('');
    setPoolAutoGrats('');
    setStaffEntries([]);
  }

  function handleSave() {
    if (!venueId) return;
    const base = { id: uid(), date, venueId, hours: Number(hours) || 0, wage, notes, createdAt: Date.now() };

    if (isPool) {
      onSave({
        ...base,
        distributionModel: 'points',
        myRoleId: venue.myPointRoleId,
        poolCash: Number(poolCash) || 0,
        poolCard: Number(poolCard) || 0,
        poolAutoGrats: Number(poolAutoGrats) || 0,
        staffEntries: staffEntries.filter((e) => e.roleId && Number(e.hours) > 0),
      });
    } else {
      onSave({
        ...base,
        distributionModel: 'tipout',
        cashTips: Number(cashTips) || 0,
        cardTips: Number(cardTips) || 0,
        autoGrats: Number(autoGrats) || 0,
        sales: Number(sales) || 0,
      });
    }
    resetFields();
    setSavedFlash(true);
    setTimeout(() => setSavedFlash(false), 2200);
  }

  const previewShift = isPool
    ? { date, venueId, distributionModel: 'points', myRoleId: venue.myPointRoleId, poolCash, poolCard, poolAutoGrats, staffEntries, hours, wage, notes }
    : { date, venueId, distributionModel: 'tipout', cashTips, cardTips, autoGrats, sales, hours, wage, notes };

  const hasAnyInput = isPool
    ? poolCash || poolCard || poolAutoGrats || hours
    : cashTips || cardTips || autoGrats || hours;
  const myRole = venue?.pointRoles?.find((r) => r.id === venue?.myPointRoleId);

  return (
    <div>
      <h1 className="screen-title">Log a shift</h1>
      <p className="screen-subtitle">
        {isPool ? "Enter tonight's pool — your share calculates automatically." : "Enter tonight's numbers — tip-outs calculate automatically."}
      </p>

      {savedFlash && (
        <div
          style={{
            background: 'var(--surface-raised)',
            border: '1px solid var(--brass)',
            borderRadius: 'var(--radius)',
            padding: '11px 14px',
            marginBottom: 16,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            color: 'var(--brass-bright)',
            fontSize: 14,
            fontWeight: 600,
          }}
        >
          <Check size={16} /> Shift saved
        </div>
      )}

      <div className="field">
        <label>Venue</label>
        <select value={venueId} onChange={(e) => setVenueId(e.target.value)}>
          {venues.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label>Date</label>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>

      {isPool ? (
        <>
          {!myRole && (
            <div className="field-hint" style={{ marginBottom: 16, color: 'var(--danger)' }}>
              No role set for you at this venue yet — set it in Setup before logging, or points won't calculate.
            </div>
          )}

          <div className="field-row">
            <div className="field">
              <label>Pool cash tips</label>
              <div className="dollar-input">
                <span>$</span>
                <input type="number" inputMode="decimal" value={poolCash} onChange={(e) => setPoolCash(e.target.value)} placeholder="0.00" />
              </div>
            </div>
            <div className="field">
              <label>Pool card tips</label>
              <div className="dollar-input">
                <span>$</span>
                <input type="number" inputMode="decimal" value={poolCard} onChange={(e) => setPoolCard(e.target.value)} placeholder="0.00" />
              </div>
            </div>
          </div>
          <div className="field-hint" style={{ marginTop: -10, marginBottom: 16 }}>
            The full amount collected by everyone sharing this pool tonight, not just you.
          </div>

          <div className="field">
            <label>Pool auto-gratuity / service charge</label>
            <div className="dollar-input">
              <span>$</span>
              <input
                type="number"
                inputMode="decimal"
                value={poolAutoGrats}
                onChange={(e) => setPoolAutoGrats(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div className="field-hint">
              Mandatory large-party gratuities and service charges that went into the pool. Leave at zero if there
              weren't any. Kept separate because these are not qualified tips.
            </div>
          </div>

          <div className="field-row">
            <div className="field">
              <label>Your hours</label>
              <input type="number" inputMode="decimal" step="0.25" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="0.0" />
            </div>
            <div className="field">
              <label>Your role</label>
              <input type="text" value={myRole ? `${myRole.name} · ${myRole.pointsPerHour} pts/hr` : 'Not set'} disabled style={{ opacity: 0.55 }} />
            </div>
          </div>

          <div className="field">
            <label>Other staff sharing the pool</label>
            {staffEntries.map((entry, i) => (
              <div className="staff-entry-row" key={entry.id}>
                <select value={entry.roleId} onChange={(e) => updateStaffEntry(i, { ...entry, roleId: e.target.value })}>
                  {(venue.pointRoles || []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.25"
                  placeholder="hours"
                  value={entry.hours}
                  onChange={(e) => updateStaffEntry(i, { ...entry, hours: e.target.value })}
                />
                <button className="remove-rule" onClick={() => removeStaffEntry(i)} aria-label="Remove staff member">
                  <X size={16} />
                </button>
              </div>
            ))}
            <button className="btn btn-secondary" onClick={addStaffEntry} disabled={!venue.pointRoles?.length}>
              <Plus size={15} /> Add staff member
            </button>
            <div className="field-hint">Everyone else who worked and shared this pool tonight, with their role and hours.</div>
          </div>
        </>
      ) : (
        <>
          <div className="field-row">
            <div className="field">
              <label>Cash tips</label>
              <div className="dollar-input">
                <span>$</span>
                <input type="number" inputMode="decimal" value={cashTips} onChange={(e) => setCashTips(e.target.value)} placeholder="0.00" />
              </div>
            </div>
            <div className="field">
              <label>Card tips</label>
              <div className="dollar-input">
                <span>$</span>
                <input type="number" inputMode="decimal" value={cardTips} onChange={(e) => setCardTips(e.target.value)} placeholder="0.00" />
              </div>
            </div>
          </div>

          <div className="field">
            <label>Auto-gratuity / service charge</label>
            <div className="dollar-input">
              <span>$</span>
              <input
                type="number"
                inputMode="decimal"
                value={autoGrats}
                onChange={(e) => setAutoGrats(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div className="field-hint">
              Mandatory gratuities on large parties, and any service charge the house added. Leave at zero if there
              weren't any. Kept separate because these are not qualified tips.
            </div>
          </div>

          {needsSales && (
            <div className="field">
              <label>Total sales</label>
              <div className="dollar-input">
                <span>$</span>
                <input type="number" inputMode="decimal" value={sales} onChange={(e) => setSales(e.target.value)} placeholder="0.00" />
              </div>
              <div className="field-hint">{venue.name}'s tip-out formula includes a % of sales, so this is needed to calculate it.</div>
            </div>
          )}

          <div className="field-row">
            <div className="field">
              <label>Hours worked</label>
              <input type="number" inputMode="decimal" step="0.25" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="0.0" />
            </div>
            <div className="field">
              <label>Wage / hr</label>
              <div className="dollar-input">
                <span>$</span>
                <input type="number" value={wage.toFixed ? wage.toFixed(2) : wage} disabled style={{ opacity: 0.55 }} />
              </div>
            </div>
          </div>
        </>
      )}

      <div className="field">
        <label>Notes (optional)</label>
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Slow Tuesday, private event, etc." />
      </div>

      {hasAnyInput && (
        <div style={{ marginBottom: 6 }}>
          <div className="field-hint" style={{ marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Preview
          </div>
          <ReceiptCard shift={previewShift} venue={venue} premiumUnlocked={premiumUnlocked} onRequirePremium={onRequirePremium} />
        </div>
      )}

      <button className="btn btn-primary" onClick={handleSave} style={{ marginTop: 4 }}>
        <Check size={16} /> Save shift
      </button>
    </div>
  );
}

/* ============================================================
   History
   ============================================================ */

const DATE_PRESETS = [
  { id: 'all', label: 'All time' },
  { id: 'month', label: 'This month' },
  { id: '30', label: 'Last 30 days' },
  { id: 'year', label: 'This year' },
  { id: 'custom', label: 'Custom' },
];

/* Shift dates are stored as plain 'YYYY-MM-DD'. Comparing those strings
   directly avoids timezone drift, which is what breaks naive Date() filters
   for anyone closing out after midnight. */
function isoToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function presetRange(preset) {
  const now = new Date();
  const iso = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (preset === 'month') return [iso(new Date(now.getFullYear(), now.getMonth(), 1)), isoToday()];
  if (preset === 'year') return [iso(new Date(now.getFullYear(), 0, 1)), isoToday()];
  if (preset === '30') {
    const from = new Date(now);
    from.setDate(now.getDate() - 29);
    return [iso(from), isoToday()];
  }
  return [null, null];
}

function History({ shifts, venues, onDelete, premiumUnlocked, onRequirePremium }) {
  const [filterVenue, setFilterVenue] = useState('all');
  const [datePreset, setDatePreset] = useState('all');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [exportState, setExportState] = useState(null);

  if (shifts.length === 0) {
    return (
      <EmptyState
        icon={<Receipt size={30} />}
        title="No shifts yet"
        desc="Once you log a shift, it shows up here as a closeout receipt."
      />
    );
  }

  const [rangeFrom, rangeTo] =
    datePreset === 'custom' ? [customFrom || null, customTo || null] : presetRange(datePreset);

  const filtered = shifts.filter((s) => {
    if (filterVenue !== 'all' && s.venueId !== filterVenue) return false;
    if (rangeFrom && s.date < rangeFrom) return false;
    if (rangeTo && s.date > rangeTo) return false;
    return true;
  });
  const sorted = [...filtered].sort((a, b) => (a.date < b.date ? 1 : -1));

  const rangeTotal = filtered.reduce(
    (sum, s) => sum + calcShift(s, venues.find((v) => v.id === s.venueId)).netTakeHome,
    0
  );
  const isFiltered = filterVenue !== 'all' || Boolean(rangeFrom) || Boolean(rangeTo);

  function clearFilters() {
    setFilterVenue('all');
    setDatePreset('all');
    setCustomFrom('');
    setCustomTo('');
  }

  async function handleExport() {
    setExportState('pending');
    const csv = shiftsToCSV(filtered, venues);
    const result = await exportCSV(csv);
    setExportState(result);
    if (result.status !== 'manual') {
      setTimeout(() => setExportState(null), 2800);
    }
  }

  return (
    <div>
      <h1 className="screen-title">History</h1>
      <p className="screen-subtitle">
        {shifts.length} shift{shifts.length !== 1 ? 's' : ''} logged
      </p>

      <div className="filter-bar">
        {venues.length > 1 && (
          <div className="filter-select">
            <Store size={13} />
            <select value={filterVenue} onChange={(e) => setFilterVenue(e.target.value)}>
              <option value="all">All venues</option>
              {venues.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
            <ChevronDown size={13} className="filter-caret" />
          </div>
        )}
        <div className="filter-select">
          <CalendarDays size={13} />
          <select value={datePreset} onChange={(e) => setDatePreset(e.target.value)}>
            {DATE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <ChevronDown size={13} className="filter-caret" />
        </div>
      </div>

      {datePreset === 'custom' && (
        <div className="date-range">
          <div className="field" style={{ marginBottom: 0 }}>
            <label>From</label>
            <input type="date" value={customFrom} max={customTo || undefined} onChange={(e) => setCustomFrom(e.target.value)} />
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label>To</label>
            <input type="date" value={customTo} min={customFrom || undefined} onChange={(e) => setCustomTo(e.target.value)} />
          </div>
        </div>
      )}

      {isFiltered && (
        <div className="filter-summary">
          <span>
            <strong>{filtered.length}</strong> shift{filtered.length !== 1 ? 's' : ''} · <strong>{fmt(rangeTotal)}</strong>
          </span>
          <button className="filter-clear" onClick={clearFilters}>
            Clear
          </button>
        </div>
      )}

      <button className="btn btn-secondary" onClick={handleExport} disabled={exportState === 'pending'}>
        <Share2 size={15} />
        {exportState === 'pending' ? 'Preparing…' : isFiltered ? 'Export these shifts as CSV' : 'Export as CSV'}
      </button>

      {exportState?.status === 'shared' && <div className="export-status">Sent to share sheet.</div>}
      {exportState?.status === 'saved' && <div className="export-status">Saved to device.</div>}
      {exportState?.status === 'copied' && <div className="export-status">Copied to clipboard.</div>}
      {exportState?.status === 'manual' && (
        <div className="copy-fallback">
          <div className="field-hint">Automatic export didn't work — select and copy manually below.</div>
          <textarea readOnly value={shiftsToCSV(filtered, venues)} onFocus={(e) => e.target.select()} />
        </div>
      )}

      <div style={{ marginTop: 18 }}>
        {sorted.length === 0 && (
          <div className="range-empty">No shifts in this range. Try widening the dates or picking All time.</div>
        )}
        {sorted.map((s) => (
          <ReceiptCard
            key={s.id}
            shift={s}
            venue={venues.find((v) => v.id === s.venueId)}
            onDelete={() => onDelete(s.id)}
            premiumUnlocked={premiumUnlocked}
            onRequirePremium={onRequirePremium}
          />
        ))}
      </div>
    </div>
  );
}

/* ============================================================
   Dashboard
   ============================================================ */

function Dashboard({ shifts, venues, premiumUnlocked, premiumPrice, onPurchase, purchaseState }) {
  if (shifts.length === 0) {
    return (
      <EmptyState
        icon={<BarChart3 size={30} />}
        title="Nothing to show yet"
        desc="Log a few shifts and your totals, trends, and best nights will show up here."
      />
    );
  }

  const enriched = shifts.map((s) => ({ ...s, calc: calcShift(s, venues.find((v) => v.id === s.venueId)) }));

  const now = new Date();
  const startOfWeek = new Date(now);
  startOfWeek.setDate(now.getDate() - now.getDay());
  startOfWeek.setHours(0, 0, 0, 0);
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const startOfYear = new Date(now.getFullYear(), 0, 1);

  const inRange = (s, start) => new Date(s.date + 'T00:00:00') >= start;
  const sum = (arr, key) => arr.reduce((acc, x) => acc + x.calc[key], 0);

  const weekTotal = sum(enriched.filter((s) => inRange(s, startOfWeek)), 'netTakeHome');
  const monthTotal = sum(enriched.filter((s) => inRange(s, startOfMonth)), 'netTakeHome');
  const yearTotal = sum(enriched.filter((s) => inRange(s, startOfYear)), 'netTakeHome');
  const avgPerShift = sum(enriched, 'netTakeHome') / enriched.length;

  const totalCash = sum(enriched, 'cash');
  const totalCard = sum(enriched, 'card');
  const cashCardTotal = totalCash + totalCard || 1;
  const hasPoolShifts = enriched.some((s) => s.calc.model === 'points');

  // Forecast: last-90-days pattern projected across the rest of the current month.
  const lookbackStart = new Date(now);
  lookbackStart.setDate(now.getDate() - 90);
  const recentShifts = enriched.filter((s) => new Date(s.date + 'T00:00:00') >= lookbackStart);
  const earliestDate = enriched.reduce((min, s) => {
    const d = new Date(s.date + 'T00:00:00');
    return d < min ? d : min;
  }, now);
  const daysTracked = Math.max(1, Math.min(90, Math.round((now - Math.max(earliestDate, lookbackStart)) / 86400000) + 1));
  const monthShiftsSoFar = enriched.filter((s) => inRange(s, startOfMonth));
  const earnedThisMonth = sum(monthShiftsSoFar, 'netTakeHome');
  const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const daysRemaining = Math.max(0, endOfMonth.getDate() - now.getDate());

  let forecast = null;
  if (recentShifts.length >= 3) {
    const avgPerShiftRecent = sum(recentShifts, 'netTakeHome') / recentShifts.length;
    const shiftsPerDay = recentShifts.length / daysTracked;
    const projectedRemainingShifts = shiftsPerDay * daysRemaining;
    const projectedRemainingEarnings = projectedRemainingShifts * avgPerShiftRecent;
    forecast = {
      avgPerShiftRecent,
      shiftsPerDay,
      projectedRemainingShifts,
      projectedRemainingEarnings,
      earnedThisMonth,
      daysRemaining,
      projectedTotal: earnedThisMonth + projectedRemainingEarnings,
    };
  }

  const byTakeHome = [...enriched].sort((a, b) => b.calc.netTakeHome - a.calc.netTakeHome);
  const best = byTakeHome[0];
  const worst = byTakeHome[byTakeHome.length - 1];
  const showWorst = worst && worst.id !== best?.id;

  const recent = [...enriched].sort((a, b) => new Date(a.date) - new Date(b.date)).slice(-8);
  const maxVal = Math.max(...recent.map((r) => r.calc.netTakeHome), 1);

  const dowNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dowBuckets = dowNames.map(() => ({ sum: 0, count: 0 }));
  enriched.forEach((s) => {
    const dow = new Date(s.date + 'T00:00:00').getDay();
    dowBuckets[dow].sum += s.calc.netTakeHome;
    dowBuckets[dow].count += 1;
  });
  const dowAverages = dowBuckets.map((b, i) => ({ day: dowNames[i], avg: b.count ? b.sum / b.count : 0, count: b.count }));
  const maxDow = Math.max(...dowAverages.map((d) => d.avg), 1);

  return (
    <div>
      <h1 className="screen-title">Dashboard</h1>
      <p className="screen-subtitle">Your numbers, at a glance.</p>

      {CLOSED_TEST_PREMIUM_UNLOCK && (
        <div className="test-build-banner">
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            <strong>Test build.</strong> Premium is unlocked for everyone and nothing was purchased. Not for release.
          </span>
        </div>
      )}

      <div className="stat-grid">
        <div className="stat-card">
          <div className="stat-label">This week</div>
          <div className="stat-value accent">{fmt(weekTotal)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">This month</div>
          <div className="stat-value accent">{fmt(monthTotal)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Avg / shift</div>
          <div className="stat-value">{fmt(avgPerShift)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Year to date</div>
          <div className="stat-value">{fmt(yearTotal)}</div>
        </div>
      </div>

      {!premiumUnlocked ? (
        <UpsellPanel
          title="Deeper insight into your money"
          description="Month-end forecasting, day-of-week trends, cash vs. card, and your best and slowest shifts — unlock once, yours forever."
          premiumPrice={premiumPrice}
          onPurchase={onPurchase}
          purchaseState={purchaseState}
        />
      ) : (
        <>
          <div className="panel">
            <div className="panel-title">Month-end forecast</div>
            {forecast ? (
              <>
                <div className="forecast-row">
                  <span>Earned so far this month</span>
                  <span className="fval">{fmt(forecast.earnedThisMonth)}</span>
                </div>
                <div className="forecast-row">
                  <span>Your avg per shift (last {daysTracked}d)</span>
                  <span className="fval">{fmt(forecast.avgPerShiftRecent)}</span>
                </div>
                <div className="forecast-row">
                  <span>Projected shifts left this month</span>
                  <span className="fval">~{forecast.projectedRemainingShifts.toFixed(1)}</span>
                </div>
                <div className="forecast-total">
                  <div className="flabel">Projected month-end total</div>
                  <div className="fnum">{fmt(forecast.projectedTotal)}</div>
                </div>
                <div className="field-hint" style={{ marginTop: 8 }}>
                  Based entirely on your own last {daysTracked} days — not an industry average, and not a guarantee.
                </div>
              </>
            ) : (
              <div className="field-hint">Log a few more shifts and a month-end projection will show up here.</div>
            )}
          </div>

          <div className="panel">
            <div className="panel-title">
              Last {recent.length} shift{recent.length !== 1 ? 's' : ''}
            </div>
            <div className="bar-chart">
              {recent.map((r) => (
                <div className="bar-col" key={r.id}>
                  <div className="bar" style={{ height: `${Math.max((r.calc.netTakeHome / maxVal) * 100, 3)}%` }} />
                  <div className="bar-label">{shortDate(r.date)}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="panel">
            <div className="panel-title">Average by day of week</div>
            <div className="bar-chart dow">
              {dowAverages.map((d) => (
                <div className="bar-col" key={d.day}>
                  <div
                    className={`bar${d.count === 0 ? ' empty' : ''}`}
                    style={{ height: `${d.count ? Math.max((d.avg / maxDow) * 100, 3) : 3}%` }}
                  />
                  <div className="bar-label">{d.day}</div>
                </div>
              ))}
            </div>
            <div className="field-hint" style={{ marginTop: 10 }}>
              Based on {enriched.length} logged shift{enriched.length !== 1 ? 's' : ''} so far — fills in more as you log.
            </div>
          </div>

          <div className="panel">
            <div className="panel-title">Cash vs. card</div>
            <div className="split-bar">
              <div className="cash" style={{ width: `${(totalCash / cashCardTotal) * 100}%` }} />
              <div className="card" style={{ width: `${(totalCard / cashCardTotal) * 100}%` }} />
            </div>
            <div className="split-legend">
              <span className="cash-label">Cash {fmt(totalCash)}</span>
              <span className="card-label">Card {fmt(totalCard)}</span>
            </div>
            {hasPoolShifts && (
              <div className="field-hint" style={{ marginTop: 10 }}>
                Pool shifts sit out of this one — a shared pool doesn't cleanly split into "your" cash vs. card.
              </div>
            )}
          </div>

          {best && (
            <div className="panel">
              <div className="panel-title">Best shift</div>
              <ReceiptCard
                shift={best}
                venue={venues.find((v) => v.id === best.venueId)}
                premiumUnlocked={premiumUnlocked}
                onRequirePremium={onPurchase}
              />
            </div>
          )}

          {showWorst && (
            <div className="panel">
              <div className="panel-title">Slowest shift</div>
              <ReceiptCard
                shift={worst}
                venue={venues.find((v) => v.id === worst.venueId)}
                premiumUnlocked={premiumUnlocked}
                onRequirePremium={onPurchase}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ============================================================
   Taxes
   ============================================================ */

function PaycheckForm({ venues, onSave, onCancel }) {
  const [venueId, setVenueId] = useState(venues[0]?.id || '');
  const [payDate, setPayDate] = useState(todayStr());
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [amount, setAmount] = useState('');

  function handleSave() {
    if (!venueId || !periodStart || !periodEnd || !amount) return;
    onSave({ id: uid(), venueId, payDate, periodStart, periodEnd, amount: Number(amount) || 0 });
    setPeriodStart('');
    setPeriodEnd('');
    setAmount('');
  }

  return (
    <div className="panel">
      <div className="field">
        <label>Venue</label>
        <select value={venueId} onChange={(e) => setVenueId(e.target.value)}>
          {venues.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field-row">
        <div className="field">
          <label>Period start</label>
          <input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
        </div>
        <div className="field">
          <label>Period end</label>
          <input type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label>Pay date</label>
          <input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
        </div>
        <div className="field">
          <label>Paycheck amount</label>
          <div className="dollar-input">
            <span>$</span>
            <input type="number" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
          </div>
        </div>
      </div>
      <div className="field-hint" style={{ marginTop: -8, marginBottom: 16 }}>
        The full paycheck amount for this period — Closeout compares it against the card tips tracked for shifts at this venue in that date range.
      </div>
      <div style={{ display: 'flex', gap: 10 }}>
        <button className="btn btn-primary" onClick={handleSave}>
          Save paycheck
        </button>
        <button className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function Taxes({ shifts, venues, paychecks, onAddPaycheck, onDeletePaycheck, premiumUnlocked, premiumPrice, onPurchase, purchaseState }) {
  const [showPaycheckForm, setShowPaycheckForm] = useState(false);

  if (shifts.length === 0) {
    return (
      <EmptyState
        icon={<Landmark size={30} />}
        title="Nothing tracked yet"
        desc="Once you've logged shifts, your reportable tip income breaks down here by month."
      />
    );
  }

  if (!premiumUnlocked) {
    return (
      <div>
        <h1 className="screen-title">Taxes</h1>
        <p className="screen-subtitle">What you've earned in tips this year, and what's expected to be reported.</p>
        <UpsellPanel
          title="Tax tracking, done right"
          description="Year-to-date totals, a monthly cash/card breakdown, paycheck reconciliation, and a plain-language guide to how tip reporting actually works — unlock once, yours forever."
          premiumPrice={premiumPrice}
          onPurchase={onPurchase}
          purchaseState={purchaseState}
        />
      </div>
    );
  }

  const enriched = shifts.map((s) => ({ ...s, calc: calcShift(s, venues.find((v) => v.id === s.venueId)) }));
  const year = new Date().getFullYear();
  const ytdShifts = enriched.filter((s) => new Date(s.date + 'T00:00:00').getFullYear() === year);

  const ytdCash = ytdShifts.reduce((sum, s) => sum + s.calc.cash, 0);
  const ytdCard = ytdShifts.reduce((sum, s) => sum + s.calc.card, 0);
  const ytdPool = ytdShifts.reduce((sum, s) => sum + (s.calc.model === 'points' ? s.calc.myShare : 0), 0);
  const ytdTotal = ytdCash + ytdCard + ytdPool;
  const hasPoolShifts = ytdShifts.some((s) => s.calc.model === 'points');

  // IRC 224 qualified-tip tracking. Only voluntary, customer-set tips count;
  // mandatory service charges and auto-gratuities do not.
  const ytdQualified = ytdShifts.reduce((sum, s) => sum + (s.calc.qualifiedTips || 0), 0);
  const ytdNonQualified = ytdShifts.reduce((sum, s) => sum + (s.calc.nonQualifiedTips || 0), 0);
  const capPct = Math.min(100, (ytdQualified / QUALIFIED_TIP_CAP) * 100);
  const overCap = ytdQualified > QUALIFIED_TIP_CAP;
  const countedTowardCap = Math.min(ytdQualified, QUALIFIED_TIP_CAP);

  const byMonthVenue = {};
  ytdShifts.forEach((s) => {
    const monthKey = s.date.slice(0, 7);
    const key = `${monthKey}|${s.venueId}`;
    if (!byMonthVenue[key]) byMonthVenue[key] = { monthKey, venueId: s.venueId, cash: 0, card: 0, pool: 0 };
    byMonthVenue[key].cash += s.calc.cash;
    byMonthVenue[key].card += s.calc.card;
    if (s.calc.model === 'points') byMonthVenue[key].pool += s.calc.myShare;
  });
  const monthRows = Object.values(byMonthVenue).sort((a, b) => b.monthKey.localeCompare(a.monthKey));

  return (
    <div>
      <h1 className="screen-title">Taxes</h1>
      <p className="screen-subtitle">What you've earned in tips this year, and what's expected to be reported.</p>

      <div className="stat-grid">
        <div className="stat-card">
          <div className="stat-label">{year} total tips</div>
          <div className="stat-value accent">{fmt(ytdTotal)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">{year} cash tips</div>
          <div className="stat-value">{fmt(ytdCash)}</div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-title">Qualified tips, {year}</div>
        <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 14 }}>
          Federal law lets workers in tipped occupations deduct up to {fmt(QUALIFIED_TIP_CAP)} of qualified tips per
          return, for tax years 2025 through {QUALIFIED_TIP_LAST_YEAR}. A qualified tip has to be voluntary and set by
          the customer, so mandatory service charges and auto-gratuities don't count.
        </p>

        <div className="qt-figure">
          <span className="qt-amount">{fmt(ytdQualified)}</span>
          <span className="qt-of">tracked of {fmt(QUALIFIED_TIP_CAP)}</span>
        </div>

        <div className="qt-bar">
          <div className={`qt-bar-fill${overCap ? ' over' : ''}`} style={{ width: `${capPct}%` }} />
        </div>

        <div className="qt-legend">
          <span>{capPct.toFixed(0)}% of the cap</span>
          <span>{fmt(Math.max(0, QUALIFIED_TIP_CAP - countedTowardCap))} remaining</span>
        </div>

        {overCap && (
          <div className="field-hint" style={{ marginTop: 12 }}>
            Your tracked qualified tips are above the {fmt(QUALIFIED_TIP_CAP)} cap. The amount above it isn't covered by
            this deduction.
          </div>
        )}

        {ytdNonQualified > 0 && (
          <div className="qt-split">
            <div className="qt-split-row">
              <span>Qualified tips</span>
              <span className="qt-val">{fmt(ytdQualified)}</span>
            </div>
            <div className="qt-split-row">
              <span>Service charges &amp; auto-gratuities</span>
              <span className="qt-val muted">{fmt(ytdNonQualified)}</span>
            </div>
            <div className="field-hint" style={{ marginTop: 10 }}>
              Service charges are still income and still taxed — they just sit outside this particular deduction.
            </div>
          </div>
        )}

        <div className="qt-disclaimer">
          These are your own records, not tax advice, and not a filing. Eligibility depends on your occupation being on
          the IRS list, your income, and how your employer reports your tips. Social Security and Medicare tax still
          applies to tips regardless. Check with a tax professional before relying on any of it.
        </div>
      </div>

      <div className="panel">
        <div className="panel-title">Monthly breakdown, by venue</div>
        <div className="tax-table" style={hasPoolShifts ? { gridTemplateColumns: '0.9fr 1.1fr 0.8fr 0.8fr 0.8fr' } : undefined}>
          <div className="tax-row tax-head" style={hasPoolShifts ? { gridTemplateColumns: '0.9fr 1.1fr 0.8fr 0.8fr 0.8fr' } : undefined}>
            <span>Month</span>
            <span>Venue</span>
            <span>Cash</span>
            <span>Card</span>
            {hasPoolShifts && <span>Pool</span>}
          </div>
          {monthRows.map((r) => {
            const v = venues.find((x) => x.id === r.venueId);
            const flagged = r.cash >= 20 || r.pool >= 20;
            return (
              <div
                className="tax-row"
                key={r.monthKey + r.venueId}
                style={hasPoolShifts ? { gridTemplateColumns: '0.9fr 1.1fr 0.8fr 0.8fr 0.8fr' } : undefined}
              >
                <span>{monthLabel(r.monthKey)}</span>
                <span className="tax-venue">{v?.name || '—'}</span>
                <span className={flagged && r.cash >= 20 ? 'flag' : ''}>{fmt(r.cash)}</span>
                <span>{fmt(r.card)}</span>
                {hasPoolShifts && <span className={flagged && r.pool >= 20 ? 'flag' : ''}>{r.pool ? fmt(r.pool) : '—'}</span>}
              </div>
            );
          })}
        </div>
        <div className="field-hint" style={{ marginTop: 10 }}>
          Rows in brass had $20 or more in cash{hasPoolShifts ? ' or pool-share' : ''} tips that month at that venue — the threshold where the IRS expects tips reported to your employer.
        </div>
      </div>

      <div className="panel">
        <div className="panel-title">Paycheck reconciliation</div>
        <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 14 }}>
          Card tips usually arrive on a paycheck, not that night. Log what actually shows up and see if it matches what was tracked.
        </p>

        {paychecks.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            {[...paychecks]
              .sort((a, b) => new Date(b.payDate) - new Date(a.payDate))
              .map((pc) => {
                const v = venues.find((x) => x.id === pc.venueId);
                const rec = calcPaycheckReconciliation(pc, shifts, venues);
                const isMatch = Math.abs(rec.diff) < 1;
                return (
                  <div className="paycheck-card" key={pc.id}>
                    <div className="pc-head">
                      <span className="pc-venue">{v?.name || 'Unknown venue'}</span>
                      <span className="pc-period">
                        {shortDate(pc.periodStart)}–{shortDate(pc.periodEnd)}
                      </span>
                    </div>
                    <div className="pc-compare">
                      <span>Tracked card tips ({rec.shiftCount} shift{rec.shiftCount !== 1 ? 's' : ''})</span>
                      <span className="pc-val">{fmt(rec.tracked)}</span>
                    </div>
                    <div className="pc-compare">
                      <span>Paycheck amount</span>
                      <span className="pc-val">{fmt(Number(pc.amount))}</span>
                    </div>
                    <div className={`pc-diff ${isMatch ? 'match' : 'short'}`}>
                      <span>{isMatch ? 'Matches' : rec.diff > 0 ? 'Paycheck ran higher by' : 'Paycheck came up short by'}</span>
                      <span className="pc-val">{isMatch ? '✓' : fmt(Math.abs(rec.diff))}</span>
                    </div>
                    {rec.poolShiftsInPeriod > 0 && (
                      <div className="field-hint" style={{ marginTop: 8 }}>
                        {rec.poolShiftsInPeriod} pool-based shift{rec.poolShiftsInPeriod !== 1 ? 's' : ''} in this period aren't included above — pool shares don't cleanly split into card vs. cash.
                      </div>
                    )}
                    <div className="receipt-actions" style={{ marginTop: 4 }}>
                      <button onClick={() => onDeletePaycheck(pc.id)}>
                        <Trash2 size={12} /> Delete
                      </button>
                    </div>
                  </div>
                );
              })}
          </div>
        )}

        {showPaycheckForm ? (
          <PaycheckForm
            venues={venues}
            onSave={(pc) => {
              onAddPaycheck(pc);
              setShowPaycheckForm(false);
            }}
            onCancel={() => setShowPaycheckForm(false)}
          />
        ) : (
          <button className="btn btn-secondary" onClick={() => setShowPaycheckForm(true)}>
            <Plus size={15} /> Log a paycheck
          </button>
        )}
      </div>

      <div className="panel callout">
        <div className="panel-title">How tip reporting actually works</div>
        <p>Card tips usually reach your employer automatically through the point-of-sale system and show up already accounted for on your W-2.</p>
        <p>Cash tips are on you. If cash tips at one job total $20 or more in a month, you're expected to report them to that employer by the 10th of the next month — Form 4070 covers this, though most employers have their own way to take the report.</p>
        {hasPoolShifts && (
          <p>A pooled-tip share follows the same $20 rule if any part of it reaches you as cash — worth checking with whoever runs your venue's pool on how your cut actually gets paid out.</p>
        )}
        <p>Tips you never reported still count as income. At filing time they go on Form 4137 with your return, which also adds the Social Security and Medicare tax that wasn't withheld along the way.</p>
        <p className="disclaimer">This is general information, not tax advice for your specific situation — a tax preparer can tell you what actually applies to your return.</p>
      </div>
    </div>
  );
}

/* ============================================================
   Root app
   ============================================================ */

export default function App() {
  const [venues, setVenues] = useState(() => loadJSON('closeout:venues', []));
  const [shifts, setShifts] = useState(() => loadJSON('closeout:shifts', []));
  const [paychecks, setPaychecks] = useState(() => loadJSON('closeout:paychecks', []));
  const [defaultVenueId, setDefaultVenueId] = useState(() => loadJSON('closeout:defaultVenue', null));
  const [remindersEnabled, setRemindersEnabled] = useState(() => loadJSON('closeout:remindersEnabled', false));
  const [reminderTime, setReminderTime] = useState(() => loadJSON('closeout:reminderTime', '23:30'));
  const [activeTab, setActiveTab] = useState(() => (loadJSON('closeout:venues', []).length === 0 ? 'setup' : 'log'));
  // Shown on first launch only. Stored separately from app data so a reset
  // doesn't replay the tour at someone who has already seen it.
  const [showTour, setShowTour] = useState(() => !loadJSON('closeout:tourDone', false));
  const [premiumUnlocked, setPremiumUnlocked] = useState(false);
  const [premiumPrice, setPremiumPrice] = useState(null);
  const [purchaseState, setPurchaseState] = useState(null);
  const [restoreState, setRestoreState] = useState(null);

  function finishTour(goToSetup) {
    localStorage.setItem('closeout:tourDone', JSON.stringify(true));
    setShowTour(false);
    if (goToSetup) setActiveTab('setup');
  }

  function handleResetData() {
    // Clear persisted state first so a crash mid-reset can't leave a half-wiped
    // store that reloads into a broken shape.
    [
      'closeout:venues',
      'closeout:shifts',
      'closeout:paychecks',
      'closeout:defaultVenue',
      'closeout:remindersEnabled',
      'closeout:reminderTime',
    ].forEach((k) => localStorage.removeItem(k));

    setVenues([]);
    setShifts([]);
    setPaychecks([]);
    setDefaultVenueId(null);
    setRemindersEnabled(false);
    setReminderTime('23:30');
    setActiveTab('setup');
    // Premium is a purchase, not local data — it stays, and is re-verified with
    // Play on next launch anyway.
  }

  useEffect(() => {
    localStorage.setItem('closeout:venues', JSON.stringify(venues));
  }, [venues]);
  useEffect(() => {
    localStorage.setItem('closeout:shifts', JSON.stringify(shifts));
  }, [shifts]);
  useEffect(() => {
    localStorage.setItem('closeout:paychecks', JSON.stringify(paychecks));
  }, [paychecks]);
  useEffect(() => {
    localStorage.setItem('closeout:defaultVenue', JSON.stringify(defaultVenueId));
  }, [defaultVenueId]);
  useEffect(() => {
    localStorage.setItem('closeout:remindersEnabled', JSON.stringify(remindersEnabled));
  }, [remindersEnabled]);
  useEffect(() => {
    localStorage.setItem('closeout:reminderTime', JSON.stringify(reminderTime));
  }, [reminderTime]);

  // Re-arm the next reminder whenever the app opens, if enabled — the same
  // one-time-reschedule pattern used in Life Flame, since `repeats: true`
  // isn't reliable on Android.
  useEffect(() => {
    if (remindersEnabled) {
      const [h, m] = reminderTime.split(':').map(Number);
      scheduleReminder(h, m);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Check existing purchase status and fetch the real store price on launch.
  useEffect(() => {
    if (CLOSED_TEST_PREMIUM_UNLOCK) {
      setPremiumUnlocked(true);
    } else {
      checkPremiumStatus().then(setPremiumUnlocked);
    }
    fetchPremiumProduct().then((product) => {
      if (product?.priceString) setPremiumPrice(product.priceString);
    });
  }, []);

  async function handlePurchase() {
    setPurchaseState('working');
    const result = await purchasePremium();
    if (result.status === 'purchased') {
      setPremiumUnlocked(true);
    }
    setPurchaseState(result.status);
    setTimeout(() => setPurchaseState(null), 2800);
  }

  async function handleRestore() {
    setRestoreState('working');
    const result = await restorePremiumPurchase();
    if (result.status === 'restored') {
      setPremiumUnlocked(true);
    }
    setRestoreState(result.status);
    setTimeout(() => setRestoreState(null), 3200);
  }

  function addVenue(v) {
    setVenues((prev) => [...prev, v]);
    setDefaultVenueId((prev) => prev || v.id);
    setActiveTab('log');
  }
  function updateVenue(v) {
    setVenues((prev) => prev.map((x) => (x.id === v.id ? v : x)));
  }
  function deleteVenue(id) {
    setVenues((prev) => prev.filter((x) => x.id !== id));
    setDefaultVenueId((prev) => (prev === id ? null : prev));
  }
  function saveShift(s) {
    setShifts((prev) => [...prev, s]);
  }
  function deleteShift(id) {
    setShifts((prev) => prev.filter((x) => x.id !== id));
  }
  function addPaycheck(p) {
    setPaychecks((prev) => [...prev, p]);
  }
  function deletePaycheck(id) {
    setPaychecks((prev) => prev.filter((x) => x.id !== id));
  }

  async function toggleReminders(next) {
    setRemindersEnabled(next);
    if (next) {
      const [h, m] = reminderTime.split(':').map(Number);
      await scheduleReminder(h, m);
    } else {
      await cancelReminder();
    }
  }
  async function changeReminderTime(time) {
    setReminderTime(time);
    if (remindersEnabled) {
      const [h, m] = time.split(':').map(Number);
      await scheduleReminder(h, m);
    }
  }

  function handleExportBackup() {
    return exportBackup(venues, shifts, paychecks);
  }
  function handleImportBackup(file) {
    return readBackupFile(file).then((data) => {
      setVenues(data.venues);
      setShifts(data.shifts);
      setPaychecks(data.paychecks);
    });
  }

  const defaultVenue = venues.find((v) => v.id === defaultVenueId) || venues[0];

  return (
    <div className="app-shell">
      {showTour && <Tour onFinish={finishTour} />}

      <header className="app-header">
        <div className="wordmark">
          Close<em>out</em>
        </div>
        {defaultVenue && <div className="venue-chip">{defaultVenue.name}</div>}
      </header>

      <main className="app-main">
        {activeTab === 'log' && (
          <LogShift
            venues={venues}
            defaultVenueId={defaultVenueId}
            onSave={saveShift}
            premiumUnlocked={premiumUnlocked}
            onRequirePremium={handlePurchase}
            onGoToSetup={() => setActiveTab('setup')}
          />
        )}
        {activeTab === 'history' && (
          <History
            shifts={shifts}
            venues={venues}
            onDelete={deleteShift}
            premiumUnlocked={premiumUnlocked}
            onRequirePremium={handlePurchase}
          />
        )}
        {activeTab === 'dashboard' && (
          <Dashboard
            shifts={shifts}
            venues={venues}
            premiumUnlocked={premiumUnlocked}
            premiumPrice={premiumPrice}
            onPurchase={handlePurchase}
            purchaseState={purchaseState}
          />
        )}
        {activeTab === 'taxes' && (
          <Taxes
            shifts={shifts}
            venues={venues}
            paychecks={paychecks}
            onAddPaycheck={addPaycheck}
            onDeletePaycheck={deletePaycheck}
            premiumUnlocked={premiumUnlocked}
            premiumPrice={premiumPrice}
            onPurchase={handlePurchase}
            purchaseState={purchaseState}
          />
        )}
        {activeTab === 'setup' && (
          <Setup
            venues={venues}
            onAddVenue={addVenue}
            onUpdateVenue={updateVenue}
            onDeleteVenue={deleteVenue}
            defaultVenueId={defaultVenueId}
            onSetDefault={setDefaultVenueId}
            remindersEnabled={remindersEnabled}
            reminderTime={reminderTime}
            onToggleReminders={toggleReminders}
            onChangeReminderTime={changeReminderTime}
            onExportBackup={handleExportBackup}
            onImportBackup={handleImportBackup}
            onResetData={handleResetData}
            onReplayTour={() => setShowTour(true)}
            premiumUnlocked={premiumUnlocked}
            premiumPrice={premiumPrice}
            onPurchase={handlePurchase}
            onRestore={handleRestore}
            purchaseState={purchaseState}
            restoreState={restoreState}
          />
        )}
      </main>

      <nav className="tab-bar">
        <button className={`tab-btn ${activeTab === 'log' ? 'active' : ''}`} onClick={() => setActiveTab('log')}>
          <Receipt />
          Log
        </button>
        <button className={`tab-btn ${activeTab === 'history' ? 'active' : ''}`} onClick={() => setActiveTab('history')}>
          <Clock />
          History
        </button>
        <button className={`tab-btn ${activeTab === 'dashboard' ? 'active' : ''}`} onClick={() => setActiveTab('dashboard')}>
          <BarChart3 />
          Dashboard
        </button>
        <button className={`tab-btn ${activeTab === 'taxes' ? 'active' : ''}`} onClick={() => setActiveTab('taxes')}>
          <Landmark />
          Taxes
        </button>
        <button className={`tab-btn ${activeTab === 'setup' ? 'active' : ''}`} onClick={() => setActiveTab('setup')}>
          <Settings />
          Setup
        </button>
      </nav>
    </div>
  );
}
