// Адреса сервера для фона шапки «Обзора» (хранение и правила — в @sky-guide/core/hero/bg.js).
// Фон с сайта виден всем, кто открывает игрока; свою картинку видит только сам игрок, вошедший на сайт.
import express from 'express';
import { getHeroBg, setHeroBg, HERO_PRESETS } from '@sky-guide/core/hero/bg.js';

export function mountHeroBgRoutes(app, { getView, isGuest = () => false } = {}) {
  const ctx = async req => {
    const v = await getView(req).catch(() => null);
    const self = !!v?.self && !isGuest(req);
    return { uuid: v?.member?.uuid || null, self };
  };
  app.get('/api/hero-bg', async (req, res) => {
    const c = await ctx(req);
    res.set('Cache-Control', 'no-store');
    res.json({ ...getHeroBg(c.uuid, { self: c.self }), canWrite: c.self && !!c.uuid, presets: HERO_PRESETS });
  });
  app.post('/api/hero-bg', express.json({ limit: '800kb' }), async (req, res) => {
    const c = await ctx(req);
    if (!c.self || !c.uuid) return res.status(403).json({ error: 'Фон можно поменять только у себя, после входа на сайт' });
    try {
      const { preset, custom } = req.body || {};
      res.json({ ...setHeroBg(c.uuid, { preset, custom }), canWrite: true });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
}
