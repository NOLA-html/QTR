import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');
const rulesContent = fs.readFileSync(rulesPath, 'utf-8');
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf-8'));

test('firestore.rules enforces global default deny and verified admin/owner RBAC', () => {
  assert.match(rulesContent, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  assert.match(rulesContent, /request\.auth\.token\.email == 'n10a\.yt@gmail\.com'/);
  assert.match(rulesContent, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesContent, /function isRecordOwner\(data\)/);
  assert.match(rulesContent, /data\.customerUid == request\.auth\.uid/);
});

test('firestore.rules locks down repairs, trackingLookup, pcOrders, and products image rules', () => {
  assert.match(rulesContent, /match \/repairs\/\{repairId\}/);
  assert.match(rulesContent, /incoming\(\)\.status == 'Received'/);
  assert.match(rulesContent, /affectedKeys\(\)\.hasOnly\(\['repairQuote', 'updatedAt'\]\)/);

  assert.match(rulesContent, /match \/trackingLookup\/\{lookupHash\}/);
  assert.match(rulesContent, /allow list: if false;/);
  assert.match(rulesContent, /isLookupHash\(lookupHash\)/);

  assert.match(rulesContent, /match \/pcOrders\/\{orderId\}/);
  assert.match(rulesContent, /incoming\(\)\.status == 'Order received'/);

  assert.match(rulesContent, /match \/products\/\{productId\}/);
  assert.match(
    rulesContent,
    /\(!data\.published \|\| \(data\.imageReviewStatus == 'verified' && !data\.isBoxPhoto && data\.centreComUrlVerified\)\)/
  );
});

test('firebase-blueprint.json defines core entities matching firestore.rules collections', () => {
  const entities = blueprint.entities || {};
  assert.ok(entities.UserProfile);
  assert.ok(entities.RepairRequest);
  assert.ok(entities.TrackingLookup);
  assert.ok(entities.Product);
  assert.ok(entities.PcOrder);

  assert.ok(blueprint.firestore?.['/repairs/{repairId}']);
  assert.ok(blueprint.firestore?.['/trackingLookup/{lookupHash}']);
  assert.ok(blueprint.firestore?.['/pcOrders/{orderId}']);
  assert.ok(blueprint.firestore?.['/products/{productId}']);
  assert.ok(blueprint.firestore?.['/users/{uid}']);
});
