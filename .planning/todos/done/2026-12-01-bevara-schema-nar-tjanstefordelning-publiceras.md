---
created: 2026-12-01
title: Behåll schemat när tjänstefördelningen publiceras med samma innehåll
area: schema
status: done
phase: "05.2"
requirements: [SCHEMA-01, SCHEMA-07, SCHEMA-08]
---

## Bakgrund

På 3012 blev det sparade helårsutkastet i version 52 inaktuellt efter att tjänstefördelning version 3 publicerades. Kontroll av revisionshistoriken visade samma undervisning och lärartilldelning före och efter. Appen krävde ett nytt schemaförslag. Det förslaget lade Aktiviteter och upplevelser i Sal 2 den 20 maj 2027 kl. 14:05–15:20, där ett sparat datumändrat psykologipass började kl. 15:15. Det nya förslaget stoppades och version 52 låg kvar.

## Önskat beteende

- Erbjud **Kontrollera befintligt schema** när den tjänstefördelning utkastet bygger på har publicerats med samma planeringsinnehåll. Behåll tider, salar, lås och datumändringar.
- Kontrollera grundschemat och de faktiska datumen mot aktuella källor, inklusive kalender, deltagare, salregler och provbokningar. Om kontrollerna passerar får behörig personal knyta utkastet till den publicerade tjänstefördelningen i en ny, spårbar revision.
- Visa berört datum och pass om kontrollen hittar en krock. Vid ändrat planeringsinnehåll visar appen vilken förändring som behöver hanteras i det ordinarie flödet. Schemapublicering kräver fortfarande ett separat beslut.

## Verifiering vid genomförande

Återskapa fallet med ett syntetiskt helårsutkast, provbokningar och datumändringar. Kontrollera som rektor att en ren statusändring kan hanteras utan omräkning, att alla placeringar och ändringar följer med och att den tidigare revisionen kan läsas. Prova även ändrad lärartilldelning, verklig salskrock på ett datum, samtidiga ändringar och åtkomst från en annan skola.

[Närliggande publiceringsflöde och verifiering](../../phases/05.3-klassorganisation/05.3-SP-13-SUMMARY.md#besked-om-opublicerad-tjänstefördelning) · [SS 12000-mappning för schemat](../../phases/05.2-schemamodul/05.2-VB-SS12000.md)

## Genomfört 2026-12-01

Flödet är installerat på 3012 och verifierat med skrivning i en isolerad skyddad miljö. [Resultat och installation](../../phases/05.2-schemamodul/05.2-SM-OMRAKNING-SUMMARY.md#behåll-schemat-när-tjänstefördelningen-publiceras)
