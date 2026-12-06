// Адреса сервера для раздела «Аксессуары»: блоки механики под планом (расчёты — в @sky-guide/core/accessories)
import { accessoryMechanics } from '@sky-guide/core/accessories/mechanics.js';
import { enrichGuide } from '@sky-guide/core/guides/refs.js';

/** Powers, Tuning Points, слоты Accessory Bag и правила Accessory Power для игрока m; без m — как для гостя */
export function accMechanics(m, a, deps) {
  const out = accessoryMechanics(m, a, deps);
  // ссылки на предметы и подсказки к терминам — как в гайдах (refs.js)
  try { enrichGuide(out, { items: deps.items, constants: deps.constants, price: deps.priceOf }); } catch (e) { console.warn('[accessories] refs:', e.message); }
  return out;
}

/**
 * GET /api/accessories/mechanics — вкладки и блоки механики для выбранного игрока; гостю без ника — без личных цифр.
 * getView(req) → { member, analysis } или null (гость)
 */
export function mountAccessoryRoutes(app, { getView, deps = {} }) {
  app.get('/api/accessories/mechanics', async (req, res) => {
    const v = await getView(req).catch(() => null);
    res.json(accMechanics(v?.member || null, v?.analysis || {}, deps));
  });
}
