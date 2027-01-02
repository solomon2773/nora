// @ts-nocheck
const express = require("express");
const db = require("../db");
const { getBackupUsage, getUserLimits } = require("../limits");
const { requireSession } = require("../middleware/auth");
const { asyncHandler } = require("../middleware/errorHandler");

const router = express.Router();
router.use(requireSession);

router.get(
  "/",
  asyncHandler(async (req, res) => {
    const [limits, agentCount, backupUsage] = await Promise.all([
      getUserLimits(req.user.id),
      db.query("SELECT COUNT(*) FROM agents WHERE user_id = $1", [req.user.id]),
      getBackupUsage(req.user.id),
    ]);
    res.json({
      ...limits,
      agents_used: Number.parseInt(agentCount.rows[0].count, 10),
      backup_storage_used_bytes: backupUsage.backup_storage_used_bytes,
    });
  }),
);

module.exports = router;
