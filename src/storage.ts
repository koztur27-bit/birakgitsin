import AsyncStorage from '@react-native-async-storage/async-storage';
import { WELCOME_TRIAL_DAYS } from './lib/proAccess';
import { clearProState, loadProState, saveProState } from './lib/proEntitlementStore';
import { AppData, AppLanguage } from './types';

const STORAGE_KEY = '@birakgitsin/data/v1';

export function detectSystemLanguage(): AppLanguage {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { NativeModules, Platform } = require('react-native') as typeof import('react-native');
    let locale: string | undefined;
    if (Platform.OS === 'android') {
      locale = NativeModules.I18nManager?.localeIdentifier;
    } else if (Platform.OS === 'ios') {
      const settings = NativeModules.SettingsManager?.settings;
      locale =
        settings?.AppleLocale ||
        (Array.isArray(settings?.AppleLanguages) ? settings.AppleLanguages[0] : undefined);
    }
    if (!locale) {
      locale = Intl.DateTimeFormat().resolvedOptions().locale;
    }
    const lower = String(locale || '').toLowerCase();
    if (lower.startsWith('tr')) return 'tr';
    return 'en';
  } catch {
    // Algılama başarısız olursa güvenli varsayılan İngilizce'dir.
  }
  return 'en';
}

const defaultData: AppData = {
  plan: null,
  logs: [],
  cravings: [],
  badges: [],
  savingsGoal: null,
  crisisReminders: [],
  isPremium: false,
  proUnlockUntil: 0,
  proTrialUsed: false,
  welcomeTrialGrantedAt: 0,
  lastAdProGrantAt: 0,
  showLockScreen: true,
  language: 'tr',
  slipLogs: [],
  coachUsage: { date: '', count: 0 },
  quitMotivation: null,
  futureOnboardingShown: false,
  happinessPrompts: {},
  inviteRedeemed: false,
  dailyPledges: [],
  ageConfirmed: false,
};

export function generateInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = 'BG';
  for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** 3 günlük PRO hediyesini yalnızca bir kez verir; sonraki açılışlarda tekrar vermez. */
function applyWelcomeTrial(data: AppData): AppData {
  if (data.proTrialUsed) return data;
  const now = Date.now();
  return {
    ...data,
    proTrialUsed: true,
    welcomeTrialGrantedAt: now,
    proUnlockUntil: data.isPremium ? (data.proUnlockUntil || 0) : Math.max(now, data.proUnlockUntil || 0) + WELCOME_TRIAL_DAYS * DAY_MS,
  };
}

export async function loadData(): Promise<AppData> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const detectedLanguage = detectSystemLanguage();
      const fresh = applyWelcomeTrial({
        ...defaultData,
        language: detectedLanguage,
        inviteCode: generateInviteCode(),
      });
      // İlk açılışta algılanan dili kalıcı sakla (manuel seçim sonradan öncelikli kalır).
      try {
        await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
      } catch {}
      return loadProState(fresh);
    }
    const parsed = JSON.parse(raw);
    const merged = applyWelcomeTrial({ ...defaultData, ...parsed } as AppData);
    if (!Array.isArray(merged.slipLogs)) merged.slipLogs = [];
    if (!merged.coachUsage || typeof merged.coachUsage !== 'object') {
      merged.coachUsage = { date: '', count: 0 };
    } else {
      merged.coachUsage = {
        date: typeof (merged.coachUsage as any).date === 'string' ? (merged.coachUsage as any).date : '',
        count: Number.isFinite((merged.coachUsage as any).count) ? Math.max(0, (merged.coachUsage as any).count) : 0,
      };
    }
    if (merged.quitMotivation && typeof merged.quitMotivation !== 'object') {
      merged.quitMotivation = null;
    } else if (merged.quitMotivation) {
      merged.quitMotivation = {
        text: typeof merged.quitMotivation.text === 'string' ? merged.quitMotivation.text : '',
        photoUri: typeof merged.quitMotivation.photoUri === 'string' ? merged.quitMotivation.photoUri : undefined,
      };
    }
    if (!merged.happinessPrompts || typeof merged.happinessPrompts !== 'object') {
      merged.happinessPrompts = {};
    }
    if (!merged.inviteCode || typeof merged.inviteCode !== 'string') {
      merged.inviteCode = generateInviteCode();
    }
    if (!Array.isArray(merged.dailyPledges)) {
      merged.dailyPledges = [];
    } else {
      merged.dailyPledges = merged.dailyPledges.filter((x: any) => typeof x === 'string');
    }
    merged.inviteRedeemed = !!merged.inviteRedeemed;
    merged.proTrialUsed = !!merged.proTrialUsed;
    merged.welcomeTrialGrantedAt = Number.isFinite(merged.welcomeTrialGrantedAt as any) ? Number(merged.welcomeTrialGrantedAt) : 0;
    merged.lastAdProGrantAt = Number.isFinite(merged.lastAdProGrantAt as any) ? Number(merged.lastAdProGrantAt) : 0;
    merged.ageConfirmed = !!merged.ageConfirmed;
    merged.futureOnboardingShown = !!merged.futureOnboardingShown;
    if (merged.language !== 'tr' && merged.language !== 'en') {
      // Manuel seçim yoksa/bozuksa sistem dilini uygula (TR -> tr, diğerleri -> en).
      merged.language = detectSystemLanguage();
    }
    const secured = await loadProState(merged);
    try {
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(secured));
    } catch {}
    return secured;
  } catch {
    const fallback = applyWelcomeTrial({
      ...defaultData,
      language: detectSystemLanguage(),
      inviteCode: generateInviteCode(),
    });
    return loadProState(fallback);
  }
}

export async function persistData(data: AppData): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Keep running even if persistence fails.
  }
  // PRO hakları düz JSON'a ek olarak imzalı SecureStore kaydına da yazılır.
  await saveProState(data);
}

export async function clearData(): Promise<void> {
  await AsyncStorage.removeItem(STORAGE_KEY);
  await clearProState();
}