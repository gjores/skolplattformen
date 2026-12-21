import { schemaBlock, type SchemaEgetBlock } from './schema-block.ts';
import type { SchemaForslag, SchemaProblem } from './schema-contract.ts';
import { SchemaFordelningError } from './schema-fordelning.ts';
import type { SchemaLabels } from './schema-underlag.ts';
import type { TjanstTeachingGroup } from './tjanst-contract.ts';

type Serie = NonNullable<SchemaForslag['svenskaSerier']>[number];

/** Bara vid generering. Läsning, diagnos och granskning ska även fungera med hinder. */
export function kontrolleraSvenskaSerier(serier: Serie[] = []) {
  const hinder = serier.filter(s => s.status === 'hinder');
  if (hinder.length) throw new SchemaFordelningError(hinder.map(s => `${s.namn} kan inte läggas samtidigt. ${s.text}`));
}

/** Organisationens val gäller hela serien. Nummer inom termin följer samma ordning som egna block.
 * Bara passens lokala id:n går till motorn. Serierna blir aldrig redigerbara block i villkoren. */
export function schemaBlockMedSvenska(block: SchemaEgetBlock[] = [], problem: SchemaProblem, labels: SchemaLabels, groups: TjanstTeachingGroup[], utanTidIPerioden: ReadonlySet<string>) {
  const serier: Serie[] = [], uppsattningar = new Map<string, TjanstTeachingGroup[]>();
  for (const g of groups) {
    const id = g.svenska?.simultaneousSetId;
    if (id) uppsattningar.set(id, [...uppsattningar.get(id) ?? [], g]);
  }
  if (!uppsattningar.size) return { ...schemaBlock(block, problem, labels), serier };
  const kallor = new Map(labels.activities.map(a => [a.ref, a.id])), pass = new Map<string, SchemaLabels['lessons']>();
  for (const l of labels.lessons) {
    if (!pass.has(l.activity)) pass.set(l.activity, []);
    pass.get(l.activity)!.push(l);
  }
  const automatiska: SchemaEgetBlock[] = [], tillhor = new Map<string, Serie>();
  for (const [id, grupper] of uppsattningar) {
    // En serie som bara går på våren ställer inga krav på en fristående höstberäkning.
    if (grupper.every(g => utanTidIPerioden.has(g.groupId))) continue;
    const rader = grupper.map(g => {
      const ref = `undervisning:${g.sourceKey}`;
      return { ref, lektioner: pass.get(kallor.get(ref) ?? '') ?? [] };
    });
    const lessons = rader.flatMap(r => r.lektioner.map(l => l.id));
    const namn = grupper.map(g => g.name).join(' + ').slice(0, 240).trim();
    const serie: Serie = { id, namn, lessons, status: 'hinder', text: '' };
    serier.push(serie);
    if (grupper.length < 2 || grupper.some(g => g.stale) || rader.some(r => !r.lektioner.length)) {
      serie.text = 'Alla grupper i serien behöver vara aktuella och ha pass i perioden. Kontrollera grupperna och tjänstefördelningen.';
      continue;
    }
    const kopplingar: SchemaEgetBlock[] = [];
    for (const term of [null, 'ht', 'vt'] as const) {
      const antal = rader.map(r => r.lektioner.filter(l => l.term === term).length);
      if (new Set(antal).size > 1) {
        serie.text = 'Grupperna har olika antal pass eller olika terminer. Välj samma antal pass per termin eller ändra samtidigheten i organisationen.';
        break;
      }
      for (let i = 1; i <= antal[0]; i++) {
        kopplingar.push({ id: `sv-${serier.length}-${term ?? 'ar'}-${i}`, namn, medlemmar: rader.map(r => ({ ref: r.ref, term, pass: i })) });
      }
    }
    if (serie.text) continue;
    serie.status = 'aktivt';
    serie.text = `${grupper.length} grupper har ${kopplingar.length === 1 ? 'en gemensam start' : `${kopplingar.length} gemensamma starter`}. Passen kan sluta vid olika tider.`;
    for (const b of kopplingar) {
      automatiska.push(b);
      tillhor.set(b.id, serie);
    }
  }
  // Pröva även indirekta krockar genom egna block. Ta bort hela serien om ett enda pass har hinder.
  let resultat = schemaBlock([...block, ...automatiska], problem, labels);
  let provaIgen = false;
  for (const b of resultat.status) {
    const serie = tillhor.get(b.id);
    if (serie && serie.status === 'aktivt' && b.status !== 'aktivt') {
      serie.status = 'hinder';
      const egna = b.grupp.flatMap(id => block.filter(x => x.id === id).map(x => x.namn));
      const info = egna.length ? `Kontrollera även ${egna.join(', ')} bland egna block. ` : '';
      serie.text = (info + b.text).slice(0, 1500).trim();
      provaIgen = true;
    }
  }
  if (provaIgen) resultat = schemaBlock([...block, ...automatiska.filter(b => tillhor.get(b.id)?.status === 'aktivt')], problem, labels);
  const status = resultat.status.filter(b => !tillhor.has(b.id)).map(b => ({
    ...b, grupp: b.grupp.filter(id => !tillhor.has(id)), text: b.text.slice(0, 4000).trim(),
  }));
  return { links: resultat.links, status, serier };
}
