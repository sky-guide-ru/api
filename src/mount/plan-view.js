// Адрес страницы «Что делать» на графе справочника (расчёт — planView в @sky-guide/core/plan)
import * as corePlan from '@sky-guide/core/plan/index.js';
import { makeCtx } from '@sky-guide/core/advisor/lib/util.js';

/** GET /api/plan-view?style=auto|buy|farm&focus=combat — направления на выбор (одно за раз), шаги по выбранному, дополнительные занятия, режим профиля.
 * market — { price, lots }: почём купить и сколько лотов на аукционе */
export function mountPlanView(app, { getView, market = {} }) {
  app.get('/api/plan-view', async (req, res) => {
    try {
      const v = await getView(req);
      if (!v?.member) return res.status(404).json({ error: 'Нет профиля' });
      const ctx = makeCtx(v.member, v.analysis?.acc, v.analysis?.gear, market);
      res.set('Cache-Control', 'no-store').json(corePlan.planView(ctx, { style: String(req.query.style || 'auto'), focus: String(req.query.focus || '').split(',')[0].replace(/[^\w-]/g, '') || null, ...(req.query.max ? { max: Math.min(+req.query.max || 6, 12) } : {}), legacy: v.analysis?.roadmap || [] }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  /** GET /api/plan-view/branch/:id?style= — срез маршрута по одной ветке (для блока «Что делать» в гайде) */
  app.get('/api/plan-view/branch/:id', async (req, res) => {
    try {
      const v = await getView(req);
      if (!v?.member) return res.status(404).json({ error: 'Нет профиля' });
      const ctx = makeCtx(v.member, v.analysis?.acc, v.analysis?.gear, market);
      res.set('Cache-Control', 'no-store').json(corePlan.branchView(ctx, String(req.params.id).replace(/[^\w-]/g, ''), { style: String(req.query.style || 'auto'), legacy: v.analysis?.roadmap || [] }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}
