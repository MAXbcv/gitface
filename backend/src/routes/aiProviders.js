'use strict';

const express = require('express');
const {
  PRESETS,
  listProviders,
  createProvider,
  updateProvider,
  deleteProvider,
  testProvider,
} = require('../services/ai');
const { asyncHandler } = require('../middleware/errors');

const router = express.Router();

router.get(
  '/presets',
  asyncHandler(async (req, res) => {
    res.json({
      data: PRESETS.map((p) => ({
        id: p.id,
        nom: p.nom,
        type: p.type,
        base_url: p.base_url,
        modele: p.modele,
        free: p.free,
        mcp: Boolean(p.mcp),
        description: p.description,
      })),
    });
  })
);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const data = await listProviders();
    res.json({ data, total: data.length });
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const provider = await createProvider(req.body || {});
    res.status(201).json(provider);
  })
);

router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const provider = await updateProvider(req.params.id, req.body || {});
    res.json(provider);
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    await deleteProvider(req.params.id);
    res.json({ ok: true, id: Number(req.params.id) });
  })
);

router.post(
  '/:id/test',
  asyncHandler(async (req, res) => {
    const result = await testProvider(req.params.id);
    res.json(result);
  })
);

module.exports = router;
