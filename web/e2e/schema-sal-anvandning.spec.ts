// Förbered och datumdialogen i samma arbetsyta. Syntetiskt utkast och salregister i minnet.
import { expect, mockSkolsalar, schemaTestDraft, test } from './schema-test';
import { bas, headers, lagt, mockUnderlag, utanBerakning } from './schema-underlag-mock';
import { parseSchemaDraftSave, SCHEMA_DRAFT_VERSION } from '../lib/schema-draft-contract.ts';
import { sattSalbehov, tomtSalbehov } from '../lib/schema-salregister.ts';
import { medSkolsalar } from '../lib/skolsalar.ts';

test('Förbered visar varför en sal passar och öppnar rätt matematikpass utan att spara', async ({ page, schemaDraftServer: server }) => {
  const skola = { nasta: 5, salar: [
    { id: 'sal-1', name: 'Ordinarie', platser: 24, typ: 'Klassrum', utrustning: ['projektor'] },
    { id: 'sal-2', name: 'Lilla salen', platser: 18, typ: 'Klassrum', utrustning: ['projektor'] },
    { id: 'sal-3', name: 'Grupprummet', platser: 22, typ: 'Klassrum', utrustning: [] },
    { id: 'sal-4', name: 'Nya salen', platser: 22, typ: 'Klassrum', utrustning: ['projektor'] },
  ] };
  await mockSkolsalar(page, skola);
  await mockUnderlag(page);
  await page.route('**/api/lasar/nationella-prov/lasa', route => route.fulfill({ headers, json: {
    ...route.request().postDataJSON(), register: null, underlag: { gallerGymnasiet: true, deltagare: [], salar: [], vakter: [], skoldagar: ['2026-11-06'] },
  } }));
  const berakningar = await utanBerakning(page);
  const villkor = sattSalbehov(medSkolsalar(bas.villkor, skola), 'amne', 'Matematik', { ...tomtSalbehov('sarskild'), utrustning: ['projektor'] });
  const forslag = lagt(villkor);
  const { unitId, schoolYear, period, grundFingerprint } = forslag;
  const { draft } = await schemaTestDraft(parseSchemaDraftSave({
    unitId, schoolYear, period, contractVersion: SCHEMA_DRAFT_VERSION, commandId: crypto.randomUUID(), draftId: null, expectedRevision: 0,
    name: 'Matematik med projektor', basisVillkor: villkor, workingVillkor: villkor, grundFingerprint,
    placements: [{ lesson: 'pass-55', day: 4, startMin: 560, room: 'sal-1' }],
    locks: [], intentional: [], datedOverrides: [], activityTypes: [],
  }), forslag);
  server.drafts.set(`${unitId}:${schoolYear}:${period}`, draft);
  await page.goto('/e2e/fixtures/schema-preview.html');
  await expect(page.getByText('Sparat på servern', { exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: 'Arbetsytor' }).getByRole('button', { name: 'Förbered' }).click();
  await page.getByRole('button', { name: 'Pass och salar', exact: true }).click();
  const panel = page.locator('[data-omrade="salar"] details').filter({ hasText: 'Var kan salen användas?' });
  await panel.getByText('Var kan salen användas?', { exact: true }).click();
  const sal = panel.getByRole('combobox', { name: 'Sal att undersöka' });
  await panel.getByRole('combobox', { name: 'Undervisningsdag' }).selectOption('2026-11-06');
  await panel.getByRole('searchbox', { name: 'Sök undervisning' }).fill('matematik Klass 2');
  const rad = panel.getByRole('listitem').filter({ hasText: 'Matematik · Klass 2' });
  await sal.selectOption('sal-2');
  await expect(rad).toContainText('18 platser, gruppen har 22 elever.');
  await sal.selectOption('sal-3');
  await expect(rad).toContainText('Saknar projektor.');
  await expect(rad.getByRole('button', { name: /Öppna salbehovet/ })).toBeVisible();
  await expect(rad.getByRole('button', { name: /Visa pass/ })).toHaveCount(0);
  await sal.selectOption('sal-1');
  // Det här tillfället kortas fem minuter jämfört med grundschemat.
  await expect(panel).toContainText('09:20–10:25 Matematik');
  await expect(rad.getByRole('button')).toHaveCount(0);
  await sal.selectOption('sal-4');
  await expect(panel.getByRole('heading', { name: 'Uppfyller salbehovet · 1' })).toBeVisible();
  await rad.getByRole('button', { name: /Visa pass 09:20/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Ändra ett tillfälle' });
  await expect(dialog).toContainText('Matematik');
  await expect(dialog.getByLabel('Datum', { exact: true })).toHaveValue('2026-11-06');
  await expect(dialog.getByLabel('Starttid')).toHaveValue('09:20');
  await expect(dialog.getByRole('combobox', { name: 'Sal', exact: true })).toHaveValue('sal-1');
  await expect(dialog.getByRole('button', { name: 'Pröva salbyte' })).toBeEnabled();
  expect(server.saves).toHaveLength(0);
  expect(berakningar).toHaveLength(0);
});
