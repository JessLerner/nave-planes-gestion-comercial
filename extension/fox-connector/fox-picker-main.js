// Fox owns the date-picker in the page world. This bridge handles only dates;
// it does not receive credentials or lead records.
document.addEventListener('navefox:set-period', event => {
  const { start, end, requestId } = event.detail || {};
  const setDate = (name, value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const input = document.querySelector(`input[name="${name}"]`);
    if (!input || typeof window.jQuery !== 'function') return false;
    const picker = window.jQuery(input).pickadate('picker');
    if (!picker || typeof picker.set !== 'function') return false;
    const [year, month, day] = value.split('-').map(Number);
    picker.set('select', [year, month - 1, day]);
    return true;
  };
  let ok = false;
  try { ok = setDate('fecha_desde', start) && setDate('fecha_hasta', end); } catch { ok = false; }
  document.dispatchEvent(new CustomEvent('navefox:period-result', { detail: { requestId, ok } }));
});
