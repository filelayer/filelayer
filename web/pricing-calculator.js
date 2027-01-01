// The Filelayer Managed price calculator on filelayer.dev/pricing.
//
// Every price, allowance and unit weight comes from /pricing.json, the frozen
// pricing definition. This file holds the formulas and
// no figure: tools/build-pricing.mjs refuses it if a number from the pricing
// file appears here, and it computes the unit examples on the page with these
// same functions, so the page and the calculator cannot disagree.
//
// The result is an estimate from the assumptions the reader enters. It is
// never a bill.
//
// Extra usage past what a plan includes is its own switch, and while it is
// off a month never costs more than the plan's price: estimate() gives that
// unless it is told extra usage is open, and the page says which it is
// (data-overage on the form). While it is off the spending limit is 0 here,
// in the code, and is not read from the page, the address or storage.

const MIB = 1024 * 1024;
const MILLION = 1000000;

/** Bytes from a size written as on the pricing page: "100 KB", "8 MiB", "1.5 GB". */
export function parseSize(text) {
  const m = /^\s*([\d.]+)\s*(B|KB|MB|GB|KiB|MiB|GiB)\s*$/i.exec(String(text));
  if (!m) return NaN;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  const factor = { b: 1, kb: 1000, mb: 1000 * 1000, gb: 1000 * 1000 * 1000, kib: 1024, mib: MIB, gib: MIB * 1024 }[unit];
  return n * factor;
}

/**
 * The units one upload counts: a number of units for each started block of
 * the pricing file's block size, and at least one block ("ceil, minimum 1
 * block", which tools/build-pricing.mjs requires the pricing file to say).
 */
export function uploadUnits(bytes, pricing) {
  const u = pricing.units.upload;
  const blocks = Math.max(1, Math.ceil(bytes / u.block_bytes));
  return blocks * u.units_per_block;
}

/**
 * An estimate of one month on a plan. usage: uploads, uploadBytes (a typical
 * file), downloads, metadataCalls, storageGb, and for a plan with overage an
 * optional spendingLimit (the most extra the reader allows a month).
 * overageOpen: whether extra usage can be bought. Unless it is true, a plan
 * with overage is estimated as one without: its price, and refused past what
 * it includes.
 */
export function estimate(pricing, planId, usage, { overageOpen = false } = {}) {
  const plan = pricing.plans[planId];
  const w = pricing.units;
  const units =
    usage.uploads * uploadUnits(usage.uploadBytes, pricing) +
    usage.downloads * w.download +
    usage.metadataCalls * w.metadata_call;
  const extraUnits = Math.max(0, units - plan.included_units);
  const extraGb = Math.max(0, usage.storageGb - plan.included_storage_gb);
  const out = { plan: planId, units, includedUnits: plan.included_units, extraUnits, extraGb, price: plan.price_month, extra: 0, capped: false, refused: false };
  if (!plan.overage || overageOpen !== true) {
    out.refused = extraUnits > 0 || extraGb > 0;
    out.total = plan.price_month;
    return out;
  }
  const extra = (extraUnits / MILLION) * pricing.overage.per_million_units + extraGb * pricing.overage.per_gb_month;
  const limit = Number.isFinite(usage.spendingLimit) && usage.spendingLimit >= 0 ? usage.spendingLimit : Infinity;
  out.extra = Math.min(extra, limit);
  out.capped = extra > limit;
  out.total = plan.price_month + out.extra;
  return out;
}

// --- the form on the page (only in a browser) --------------------------------

/**
 * The growth scenarios above the calculator: a slider over the rows of the
 * table, and the chosen one loaded into the calculator. The rows come from
 * the table's rows (data-values) and the brand references, shown only here, from
 * /pricing-references.json. The month is estimate(), as everywhere else.
 */
function scenarios(pricing, form, money, syncRanges, show, overageOpen) {
  const pick = document.getElementById('scenario-pick');
  const slider = document.getElementById('scenario-slider');
  const card = document.getElementById('scenario-card');
  if (!pick || !slider || !card) return;
  const rows = [...document.querySelectorAll('tr[data-scenario]')].map((tr) => ({ id: tr.dataset.scenario, ...JSON.parse(tr.dataset.values) }));
  const words = { loadLabel: pick.dataset.loadLabel, underLoad: pick.dataset.underLoad, proNotOpen: pick.dataset.proNotOpen, pastPlan: pick.dataset.pastPlan, closed: (pick.dataset.closed ?? '').split(' ') };
  let refs = {};
  const plans = Object.keys(pricing.plans);
  const planOf = (u) => plans.find((id) => !estimate(pricing, id, u, { overageOpen }).refused) ?? plans[plans.length - 1];
  const el = (tag, text, cls) => { const e = document.createElement(tag); e.textContent = text; if (cls) e.className = cls; return e; };
  const render = () => {
    const s = rows[Number(slider.value)];
    const a = s.assumptions;
    const usage = { uploads: a.uploadsPerMonth, uploadBytes: a.avgUploadBytes, downloads: a.downloadsPerMonth, metadataCalls: a.metadataCallsPerMonth, storageGb: a.storedGb, spendingLimit: NaN };
    const plan = planOf(usage);
    const e = estimate(pricing, plan, usage, { overageOpen });
    const name = form.elements.plan.querySelector(`option[value="${plan}"]`)?.textContent ?? plan;
    card.replaceChildren(el('h4', s.size), el('p', refs[s.id] ? `${s.product} (${refs[s.id]})` : s.product, 'kind'), el('p', `${money(e.total)} a month on ${name}`, 'month'));
    if (words.closed.includes(plan)) card.append(el('p', words.proNotOpen, 'flag'));
    if (e.refused && pricing.plans[plan].overage) card.append(el('p', words.pastPlan, 'flag'));
    if (s.label) card.append(el('p', words.loadLabel, 'flag'));
    else if (words.underLoad) card.append(el('p', words.underLoad, 'flag'));
    form.elements.plan.value = plan;
    form.elements.uploads.value = String(a.uploadsPerMonth);
    form.elements.size.value = String(Number((a.avgUploadBytes / MIB).toFixed(2)));
    form.elements.downloads.value = String(a.downloadsPerMonth);
    form.elements.metadata.value = String(a.metadataCallsPerMonth);
    form.elements.storage.value = String(a.storedGb);
    // With extra usage open, the limit is required. A scenario shows its month uncapped, so it loads a limit that covers
    // its extra: the calculator then gives the same month as the card, and says what limit that month needs.
    if (overageOpen) form.elements.limit.value = String(pricing.plans[plan].overage ? Math.ceil(e.extra) : 0);
    syncRanges();
    show();
  };
  fetch('/pricing-references.json').then((r) => r.json()).then((x) => { refs = x; render(); }).catch(() => {});
  slider.addEventListener('input', render);
  pick.hidden = false;
  render();
}

if (typeof document !== 'undefined') {
  const form = document.getElementById('calculator');
  const result = document.getElementById('calculator-result');
  if (form && result) {
    fetch('/pricing.json')
      .then((r) => r.json())
      .then((pricing) => {
        const money = (n) => `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${pricing.currency}`;
        const num = (n) => n.toLocaleString('en-US');
        const overageOpen = form.dataset.overage === 'open';
        const read = () => {
          const v = (id) => Number(form.elements[id].value || 0);
          // With extra usage open, the spending limit is required, and 0 is a limit, not "none". With it closed the
          // limit is 0, here: there is no field for it, and nothing else is read for it.
          const limit = overageOpen ? Number(form.elements.limit.value || 0) : 0;
          return {
            plan: form.elements.plan.value,
            limitMissing: overageOpen && form.elements.limit.value === '',
            usage: { uploads: v('uploads'), uploadBytes: v('size') * MIB, downloads: v('downloads'), metadataCalls: v('metadata'), storageGb: v('storage'), spendingLimit: limit },
          };
        };
        const show = () => {
          const { plan, usage, limitMissing } = read();
          if (overageOpen && pricing.plans[plan].overage && limitMissing) {
            result.textContent = 'On Pro a spending limit is required: enter 0 or more. With 0, a month never costs more than the plan.';
            return;
          }
          const e = estimate(pricing, plan, usage, { overageOpen });
          const lines = [`${num(e.units)} units a month, ${num(e.includedUnits)} included.`];
          if (e.refused && !pricing.plans[plan].overage) lines.push('Over what Free includes. Free never charges: past the units, requests are refused until the next month; past the storage, uploads are refused until there is room. Or you can move to Pro.');
          else if (e.refused) lines.push('Over what Pro includes. Extra usage cannot be bought yet, so the month costs the plan\'s price, before taxes, and no more: past the units, requests that would cost more are refused until the next month; past the storage, uploads are refused until there is room.');
          else if (pricing.plans[plan].overage && overageOpen) {
            lines.push(`Extra: ${num(e.extraUnits)} units and ${num(e.extraGb)} GB of storage, ${money(e.extra)}${e.capped ? ', stopped at your spending limit; requests past it are refused' : ''}.`);
          }
          lines.push(`Estimated month: ${money(e.total)}. An estimate from the figures above, with prices ${pricing.version}. Not a bill.`);
          result.textContent = lines.join(' ');
        };
        // A slider beside each figure, on a logarithmic scale: its position p of 1000 is ten to the power (p/1000 * data-exp), minus one.
        const ranges = [...form.querySelectorAll('input[type=range][data-for]')];
        const toValue = (r) => Math.round(Math.exp((Number(r.value) / 1000) * Number(r.dataset.exp) * Math.LN10)) - 1;
        const toPos = (r, v) => Math.round((Math.log10(Math.max(0, v) + 1) / Number(r.dataset.exp)) * 1000);
        const syncRanges = () => { for (const r of ranges) r.value = String(toPos(r, Number(form.elements[r.dataset.for].value || 0))); };
        for (const r of ranges) r.addEventListener('input', () => { form.elements[r.dataset.for].value = String(toValue(r)); });
        form.addEventListener('input', (ev) => { if (!ranges.includes(ev.target)) syncRanges(); show(); });
        form.hidden = false;
        syncRanges();
        show();
        scenarios(pricing, form, money, syncRanges, show, overageOpen);
      })
      .catch(() => {
        result.textContent = 'The calculator could not load /pricing.json. The prices above are complete without it.';
      });
  }
}
