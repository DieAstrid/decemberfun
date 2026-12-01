import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/model.js';
import * as D from '../src/data.js';

function sample() {
  let s = M.emptyState();
  let area;
  let entrance;
  let session;
  ({ state: s, area } = M.addArea(s, { name: 'Nord; "Alt"', targetAmount: 50 }));
  ({ state: s, entrance } = M.addEntrance(s, area.id, { name: 'Haus 1', address: 'Weg 1, Stadt', floors: 2, apartmentsPerFloor: '1,2' }));
  ({ state: s, session } = M.startSession(s, area.id, new Date('2026-11-01T10:00:00Z')));
  s = M.recordVisit(s, session.id, { entranceId: entrance.id, apartmentId: entrance.apartments[0].id, opened: true, moneyReceived: true, amount: 7.5 });
  s = M.recordVisit(s, session.id, { entranceId: entrance.id, apartmentId: entrance.apartments[1].id, opened: true, moneyReceived: false, reason: 'no-will' });
  return { s, area, entrance, session };
}

test('JSON export/import round-trip restores the full state', () => {
  const { s } = sample();
  const restored = D.importJson(D.exportJson(s));
  assert.deepEqual(restored, s);
  assert.deepEqual(D.importJson(JSON.stringify(s)), s, 'raw state is accepted too');
});

test('importJson rejects invalid backups', () => {
  assert.throws(() => D.importJson('{nope'), /kein gültiges JSON/);
  assert.throws(() => D.importJson('{"areas":1,"sessions":[]}'), /areas fehlt/);
  const { s, session } = sample();
  const broken = structuredClone(s);
  broken.sessions[0].visits[0].apartmentId = 'unknown';
  assert.throws(() => D.importJson(JSON.stringify(broken)), /unbekannte Wohnung/);
  const twoOpen = structuredClone(s);
  twoOpen.sessions.push({ ...structuredClone(twoOpen.sessions[0]), id: session.id + 'x' });
  assert.throws(() => D.importJson(JSON.stringify(twoOpen)), /mehrere laufende/);
});

test('apartment notes survive backups, entrance edits and CSV escaping, including unvisited apartments', () => {
  let { s, area, entrance } = sample();
  const note = 'Bitte klingeln; "Hof"\nAbends';
  const aptId = entrance.apartments[0].id;
  const unvisitedId = entrance.apartments[2].id;
  s = M.updateApartmentNote(s, area.id, entrance.id, aptId, note);
  s = M.updateApartmentNote(s, area.id, entrance.id, unvisitedId, 'Noch nicht besucht');
  s = D.importJson(D.exportJson(s));
  assert.equal(M.findEntrance(s, area.id, entrance.id).apartments[0].note, note);
  s = M.updateEntrance(s, area.id, entrance.id, { floors: 3, apartmentsPerFloor: 2 });
  const apartments = M.findEntrance(s, area.id, entrance.id).apartments;
  assert.equal(apartments.find((apt) => apt.id === aptId).note, note);
  assert.equal(apartments.find((apt) => apt.id === unvisitedId).note, 'Noch nicht besucht');
  assert.equal(apartments.find((apt) => apt.floor === 2).note, undefined);
  const visits = D.parseCsv(D.exportVisitsCsv(s));
  assert.equal(visits[1][visits[0].indexOf('Wohnungsnotiz')], note);
  const rows = D.parseCsv(D.exportApartmentsCsv(s));
  assert.equal(rows.length, apartments.length + 1);
  assert.equal(rows[1][5], note);
  assert.ok(rows.some((row) => row[5] === 'Noch nicht besucht'));
  s = M.updateApartmentNote(s, area.id, entrance.id, aptId, '');
  assert.equal(D.importJson(D.exportJson(s)).areas[0].entrances[0].apartments[0].note, '');
  assert.throws(() => M.updateApartmentNote(s, area.id, entrance.id, 'missing', 'x'), /Wohnung nicht gefunden/);
});

test('legacy backups without apartment notes remain unchanged', () => {
  const { s } = sample();
  assert.deepEqual(D.importJson(D.exportJson(s)), s);
  s.areas[0].entrances[0].apartments[0].note = 42;
  assert.throws(() => D.importJson(D.exportJson(s)), /ungültige Notiz/);
});

test('skip settings survive JSON backups and entrance edits; older apartments remain active', () => {
  let { s, area, entrance } = sample();
  const aptId = entrance.apartments[0].id;
  assert.equal(D.importJson(D.exportJson(s)).areas[0].entrances[0].apartments[0].alwaysSkip, undefined);
  s = M.updateApartmentSkip(s, area.id, entrance.id, aptId, true, 'Kein Interesse; <Hinweis>');
  s = D.importJson(D.exportJson(s));
  s = M.updateEntrance(s, area.id, entrance.id, { floors: 3, apartmentsPerFloor: 2 });
  const apt = M.findEntrance(s, area.id, entrance.id).apartments.find((item) => item.id === aptId);
  assert.equal(apt.alwaysSkip, true);
  assert.equal(apt.skipReason, 'Kein Interesse; <Hinweis>');
  assert.equal(s.sessions[0].visits.length, 2);
  const invalid = structuredClone(s);
  invalid.areas[0].entrances[0].apartments[0].alwaysSkip = 'true';
  assert.throws(() => D.importJson(D.exportJson(invalid)), /ungültige Überspringen-Einstellung/);
});

test('a session-updated apartment number survives backups, entrance edits and CSV export', () => {
  let { s, area, entrance, session } = sample();
  const aptId = entrance.apartments[0].id;
  s = M.updateApartmentNote(s, area.id, entrance.id, aptId, 'Notiz');
  s = M.recordVisit(s, session.id, { entranceId: entrance.id, apartmentId: aptId, opened: true, moneyReceived: false, reason: M.REASONS.COME_BACK });
  s = M.updateApartmentNumber(s, area.id, entrance.id, aptId, '  12<A>  ');
  const visitsBeforeBackup = M.apartmentHistory(s, area.id, aptId);
  s = D.importJson(D.exportJson(s));
  s = M.updateEntrance(s, area.id, entrance.id, { floors: 2, apartmentsPerFloor: '1,2' });
  const apt = M.findEntrance(s, area.id, entrance.id).apartments[0];
  assert.equal(apt.id, aptId);
  assert.equal(apt.note, 'Notiz');
  assert.equal(M.apartmentNumber(apt), '12<A>');
  assert.deepEqual(M.apartmentHistory(s, area.id, aptId), visitsBeforeBackup);
  assert.equal(s.sessions[0].visits.find((v) => v.apartmentId === aptId).reason, M.REASONS.COME_BACK);
  assert.equal(M.sessionStats(s.sessions[0]).comeBack, 1);
  assert.equal(M.apartmentStatus(s, area.id, aptId).done, false);
  const visits = D.parseCsv(D.exportVisitsCsv(s));
  const row = visits.find((r) => r[4] === '12<A>');
  assert.equal(row[11], 'Komme wieder');
  assert.equal(D.parseCsv(D.exportApartmentsCsv(s))[1][4], '12<A>');
  const sessions = D.parseCsv(D.exportSessionsCsv(s));
  assert.equal(sessions[1][sessions[0].indexOf('Komme wieder')], '1');
  s = M.updateApartmentNumber(s, area.id, entrance.id, aptId, '');
  assert.equal(M.apartmentNumber(D.importJson(D.exportJson(s)).areas[0].entrances[0].apartments[0]), '1');
  const invalid = structuredClone(s);
  invalid.areas[0].entrances[0].apartments[0].customNumber = 12;
  assert.throws(() => D.importJson(D.exportJson(invalid)), /ungültige Wohnungsnummer/);
});

test('CSV escaping and parsing round-trip', () => {
  const rows = [['a;b', 'say "hi"', 'line\nbreak', ''], ['1', '2,5', 'x', 'y']];
  assert.deepEqual(D.parseCsv(D.toCsv(rows)), rows);
  assert.deepEqual(D.parseCsv('\uFEFFa,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']], 'comma separator detected');
});

test('visits and sessions CSV export', () => {
  const { s } = sample();
  const visits = D.parseCsv(D.exportVisitsCsv(s));
  assert.equal(visits.length, 3);
  assert.equal(visits[0][0], 'Gebiet');
  assert.equal(visits[1][0], 'Nord; "Alt"');
  assert.equal(visits[1][3], 'EG');
  assert.equal(visits[1][10], '7,5');
  assert.equal(visits[2][11], 'Kein Wille');
  const sessions = D.parseCsv(D.exportSessionsCsv(s));
  assert.equal(sessions.length, 2);
  assert.equal(sessions[1][9], '7,5');
});

test('current-year results CSV includes complete visit context and filters by visit date', () => {
  let state = M.emptyState();
  let area;
  let entrance;
  let session;
  ({ state, area } = M.addArea(state, { name: 'Gebiet Öst; "Alt"' }));
  ({ state, entrance } = M.addEntrance(state, area.id, { name: 'Haus, Nord', address: 'Weg 1', floors: 1, apartmentsPerFloor: 2 }));
  const [beforeYear, currentVisit] = entrance.apartments;
  const priorYearTime = new Date(2025, 11, 31, 23, 59);
  const currentYearTime = new Date(2026, 0, 1, 0, 1);
  ({ state, session } = M.startSession(state, area.id, new Date(2025, 11, 31, 23, 30)));
  state = M.recordVisit(state, session.id, {
    entranceId: entrance.id, apartmentId: beforeYear.id, opened: true, moneyReceived: true, amount: 3,
  }, priorYearTime);
  state = M.recordVisit(state, session.id, {
    entranceId: entrance.id, apartmentId: currentVisit.id, opened: true, moneyReceived: true, amount: 7.5,
  }, currentYearTime);
  state = M.endSession(state, session.id, new Date(2026, 0, 1, 0, 30));
  state = M.updateSessionNote(state, session.id, 'Sammelgang "Nord"\nNachtrag');
  state = M.setSessionAmount(state, session.id, 22.5);
  state = M.updateApartmentNote(state, area.id, entrance.id, currentVisit.id, 'Bitte klingeln; "Tür"\nGrüße 🙂');
  state = M.updateApartmentNumber(state, area.id, entrance.id, currentVisit.id, '72, "A"');
  ({ state, session } = M.startSession(state, area.id, new Date(2026, 10, 1, 10, 0)));
  state = M.recordVisit(state, session.id, {
    entranceId: entrance.id,
    apartmentId: currentVisit.id,
    opened: true,
    moneyReceived: false,
    reason: M.REASONS.COME_BACK,
  }, new Date(2026, 10, 1, 10, 10));
  state = M.updateApartmentSkip(state, area.id, entrance.id, currentVisit.id, true, 'Später; nochmal');

  const csv = D.exportCurrentYearResultsCsv(state, 2026);
  const rows = D.parseCsv(csv);
  const columns = rows[0];
  assert.equal(rows.length, 3, 'only the two visits with 2026 timestamps are exported');
  assert.ok(csv.includes('Gebiet Öst'), 'CSV keeps Unicode text intact');
  const janVisit = rows.find((row) => row[columns.indexOf('Betrag')] === '7,5');
  assert.ok(janVisit);
  assert.equal(janVisit[columns.indexOf('Wohnung')], '72, "A"');
  assert.equal(janVisit[columns.indexOf('Überschriebene Wohnungsnummer')], '72, "A"');
  assert.equal(janVisit[columns.indexOf('Betrag')], '7,5');
  assert.equal(janVisit[columns.indexOf('Wohnungsnotiz')], 'Bitte klingeln; "Tür"\nGrüße 🙂');
  assert.equal(janVisit[columns.indexOf('Sammelgang Start')], new Date(2025, 11, 31, 23, 30).toISOString());
  assert.equal(janVisit[columns.indexOf('Sammelgang Ende')], new Date(2026, 0, 1, 0, 30).toISOString());
  assert.equal(janVisit[columns.indexOf('Sammelgang manuell erfasster Ist-Betrag')], '22,5');
  assert.equal(janVisit[columns.indexOf('Sammelgangnotiz')], 'Sammelgang "Nord"\nNachtrag');
  const novemberVisit = rows.find((row) => row[columns.indexOf('Grund')] === 'Komme wieder');
  assert.ok(novemberVisit);
  assert.equal(novemberVisit[columns.indexOf('Geöffnet')], 'ja');
  assert.equal(novemberVisit[columns.indexOf('Geld erhalten')], 'nein');
  assert.equal(novemberVisit[columns.indexOf('Grund')], 'Komme wieder');
  assert.equal(novemberVisit[columns.indexOf('Immer überspringen')], 'ja');
  assert.equal(novemberVisit[columns.indexOf('Überspringen-Grund')], 'Später; nochmal');
  assert.equal(D.parseCsv(D.exportCurrentYearResultsCsv(state, 2025)).length, 2, 'the prior year includes only the December visit');
  assert.equal(D.parseCsv(D.exportCurrentYearResultsCsv(state, 2027)).length, 1, 'future years remain excluded');
  assert.throws(() => D.exportCurrentYearResultsCsv(state, '2026'), /Ungültiges Kalenderjahr/);
});

test('setup CSV export can be re-imported', () => {
  let { s, area } = sample();
  s = M.updateArea(s, area.id, { assignedEmails: 'Team@example.org; zweite@example.org' });
  const csv = D.exportSetupCsv(s);
  const { state, added } = D.importSetupCsv(M.emptyState(), csv);
  assert.equal(added, 1);
  assert.equal(state.areas[0].name, 'Nord; "Alt"');
  assert.deepEqual(state.areas[0].entrances[0].apartmentsPerFloor, [1, 2]);
  assert.equal(state.areas[0].entrances[0].address, 'Weg 1, Stadt');
  assert.deepEqual(state.areas[0].assignedEmails, ['team@example.org', 'zweite@example.org']);

  const merged = D.importSetupCsv(s, csv).state;
  assert.equal(merged.areas.length, 1, 'existing area is matched by name');
  assert.equal(merged.areas[0].entrances.length, 2);
  assert.deepEqual(merged.areas[0].assignedEmails, ['team@example.org', 'zweite@example.org']);
});

test('setup CSV import reports the failing line', () => {
  const csv = 'Gebiet;Eingang;Adresse;Stockwerke;Wohnungen je Stockwerk\nA;H1;;3;2\nA;H2;;0;2\n';
  assert.throws(() => D.importSetupCsv(M.emptyState(), csv), /Zeile 3/);
  assert.throws(() => D.importSetupCsv(M.emptyState(), 'x;y\n1;2'), /Kopfzeile/);
});

test('legacy setup CSV imports remain compatible and malformed assignment emails are rejected', () => {
  const legacyCsv = 'Gebiet;Eingang;Adresse;Stockwerke;Wohnungen je Stockwerk\nAlt;Haus;;1;2\n';
  assert.deepEqual(D.importSetupCsv(M.emptyState(), legacyCsv).state.areas[0].assignedEmails, []);
  const invalidCsv = 'Gebiet;Eingang;Adresse;Stockwerke;Wohnungen je Stockwerk;Zugewiesene E-Mails\nA;Haus;;1;2;kein-email\n';
  assert.throws(() => D.importSetupCsv(M.emptyState(), invalidCsv), /Zeile 2: Ungültige E-Mail-Adresse/);
});

test('setup CSV round-trips areas that do not yet have entrances', () => {
  let state = M.emptyState();
  let area;
  ({ state, area } = M.addArea(state, { name: 'Neues Gebiet', assignedEmails: 'team@example.org' }));
  const restored = D.importSetupCsv(M.emptyState(), D.exportSetupCsv(state));
  assert.equal(restored.added, 0);
  assert.equal(restored.state.areas[0].name, 'Neues Gebiet');
  assert.deepEqual(restored.state.areas[0].assignedEmails, ['team@example.org']);
});
