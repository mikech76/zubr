import { describe, expect, it } from 'vitest';
import { createFacts } from '../src/domain/facts';
import { answerPhrase, ruNumber } from '../src/ui/audio';
import {
  DEFAULT_SETTINGS,
  PROFILE_AVATARS,
  PROFILE_LABELS,
  createDefaultDoc,
  createProfileId,
  flushProfiles,
  getActiveProfileId,
  listProfiles,
  loadProfile,
  replaceFact,
  saveProfile,
  setActiveProfileId,
} from '../src/storage/repository';
import type { ProfileDoc, ProfileMeta } from '../src/storage/repository';

function profile(id: string): ProfileMeta {
  return { id, labelId: PROFILE_LABELS[0], avatarId: PROFILE_AVATARS[0], createdAt: Date.now() };
}

describe('ruNumber', () => {
  it('покрывает исключения 11–19, десятки и 100', () => {
    expect(ruNumber(0)).toBe('ноль');
    expect(ruNumber(7)).toBe('семь');
    expect(ruNumber(11)).toBe('одиннадцать');
    expect(ruNumber(15)).toBe('пятнадцать');
    expect(ruNumber(20)).toBe('двадцать');
    expect(ruNumber(21)).toBe('двадцать один');
    expect(ruNumber(40)).toBe('сорок');
    expect(ruNumber(56)).toBe('пятьдесят шесть');
    expect(ruNumber(90)).toBe('девяносто');
    expect(ruNumber(100)).toBe('сто');
  });

  it('собирает фразу ответа', () => {
    expect(answerPhrase(7, 8, 56)).toBe(
      'семь умножить на восемь равно пятьдесят шесть',
    );
  });
});

describe('repository', () => {
  it('предлагает 12 меток и 12 уникальных аватаров', () => {
    expect(PROFILE_LABELS).toHaveLength(12);
    expect(PROFILE_AVATARS).toHaveLength(12);
    expect(new Set(PROFILE_LABELS).size).toBe(12);
    expect(new Set(PROFILE_AVATARS).size).toBe(12);
  });

  it('createDefaultDoc даёт полный пустой документ', () => {
    const meta = profile(createProfileId(1));
    const doc = createDefaultDoc(meta);

    expect(doc.schemaVersion).toBe(1);
    expect(doc.profile).toEqual(meta);
    expect(doc.facts).toHaveLength(64);
    expect(doc.settings).toEqual(DEFAULT_SETTINGS);
    expect(doc.tasks).toEqual([]);
    expect(doc.coupons).toEqual([]);
    expect(doc.bestRun).toBeNull();
    expect(doc.ghost).toBeNull();
    expect(doc.challenges).toEqual({});
    expect(doc.recentRuns).toEqual([]);
    expect(createFacts()).toHaveLength(doc.facts.length);
  });

  it('replaceFact заменяет только нужный факт и не мутирует вход', () => {
    const doc = createDefaultDoc(profile(createProfileId(2)));
    const target = doc.facts.find((fact) => fact.a === 7 && fact.b === 8);
    expect(target).toBeDefined();

    const updated = replaceFact(doc, { ...target!, k: 0.9 });
    const same = updated.facts.find((fact) => fact.a === 7 && fact.b === 8);
    expect(same?.k).toBe(0.9);
    expect(doc.facts.find((fact) => fact.a === 7 && fact.b === 8)?.k).toBe(0.2);
    expect(updated.facts).toHaveLength(64);
  });

  it('сохраняет и читает профиль через fallback без IndexedDB', async () => {
    const meta = profile(createProfileId(3));
    const doc = createDefaultDoc(meta);
    doc.bestRun = {
      points: 123,
      height: 9,
      accuracy: 0.7,
      at: 10,
      recording: [{ t: 1000, height: 9 }],
    };

    saveProfile(doc);
    await flushProfiles();

    const loaded = await loadProfile(meta.id);
    expect(loaded?.bestRun?.points).toBe(123);

    const profiles = await listProfiles();
    expect(profiles.some((item) => item.id === meta.id)).toBe(true);
  });

  it('запоминает активный профиль', async () => {
    const meta = profile(createProfileId(4));
    saveProfile(createDefaultDoc(meta));
    await setActiveProfileId(meta.id);
    expect(await getActiveProfileId()).toBe(meta.id);
  });

  it('не делит настройки между документами', () => {
    const a: ProfileDoc = createDefaultDoc(profile(createProfileId(5)));
    const b: ProfileDoc = createDefaultDoc(profile(createProfileId(6)));
    a.settings.sound = false;
    expect(b.settings.sound).toBe(true);
  });
});
