import { Platform } from 'react-native';

export type ProductId = 'pro_monthly' | 'pro_yearly';

export type ProductInfo = {
  id: ProductId;
  title: string;
  priceLabel: string;
  description: string;
  popular?: boolean;
  /** Google Play abonelik satın alımında zorunlu offer token (Android only). */
  offerToken?: string;
};

export const PRODUCT_IDS: ProductId[] = ['pro_monthly', 'pro_yearly'];
// Lifetime pro is discontinued/cancelled as a purchasable plan, but keep recognizing
// existing lifetime purchases for entitlement restore safety.
export const ENTITLEMENT_PRODUCT_IDS = ['pro_monthly', 'pro_yearly', 'pro_lifetime'];

export const FALLBACK_PRODUCTS: ProductInfo[] = [
  {
    id: 'pro_monthly',
    title: 'Aylık',
    priceLabel: '₺29,99 / ay',
    description: 'Esnek, istediğin zaman iptal et.',
  },
  {
    id: 'pro_yearly',
    title: 'Yıllık',
    priceLabel: '₺199,99 / yıl',
    description: 'En iyi değer. Yılda bir kez öde, tüm yıl PRO.',
    popular: true,
  },
];

/**
 * Google Play aboneliklerinde offerToken iki farklı şekilde gelebilir:
 * - ham Android yanıtı: subscriptionOfferDetails[].offerToken
 * - react-native-iap v17 standardize yanıtı: subscriptionOffers[].offerTokenAndroid
 * İkisini de destekliyoruz; boş/beyazlık token kabul edilmez.
 */
function nonEmptyToken(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function extractAndroidOfferToken(product: any): string | null {
  const details = product?.subscriptionOfferDetails;
  if (Array.isArray(details)) {
    for (const detail of details) {
      const token = nonEmptyToken(detail?.offerToken);
      if (token) return token;
    }
  }

  const offers = product?.subscriptionOffers;
  if (Array.isArray(offers)) {
    for (const offer of offers) {
      const token =
        nonEmptyToken(offer?.offerTokenAndroid) ??
        nonEmptyToken(offer?.offerToken);
      if (token) return token;
    }
  }
  return null;
}

const androidOfferTokens = new Map<ProductId, string>();

/**
 * Yalnızca Play/App Store tarafından onaylanmış satın almalar yetki vermeli.
 * v17 tiplerinde purchaseState 'pending' | 'purchased' | 'unknown' olabilir;
 * askıdaki abonelikler (isSuspendedAndroid) ise kesinlikle yetki vermez.
 * Eski sürüm uyumluluğu için purchaseState yoksa izin veriyoruz.
 */
function isGrantedPurchase(purchase: any): boolean {
  if (!purchase) return false;
  if (purchase.isSuspendedAndroid === true || purchase.isSuspended === true) {
    return false;
  }
  const state = purchase.purchaseState;
  return state == null || state === 'purchased';
}

type IapModule = {
  initConnection?: () => Promise<boolean>;
  endConnection?: () => Promise<void>;
  fetchProducts?: (args: { skus: string[]; type?: string }) => Promise<any[]>;
  getProducts?: (args: { skus: string[] }) => Promise<any[]>;
  requestPurchase?: (args: any) => Promise<any>;
  finishTransaction?: (args: { purchase: any; isConsumable?: boolean }) => Promise<void>;
  getAvailablePurchases?: () => Promise<any[]>;
  purchaseUpdatedListener?: (cb: (purchase: any) => void) => { remove: () => void };
  purchaseErrorListener?: (cb: (error: any) => void) => { remove: () => void };
};

let _iap: IapModule | null | undefined;

function getIap(): IapModule | null {
  if (_iap !== undefined) return _iap;
  if (Platform.OS === 'web') {
    _iap = null;
    return _iap;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('react-native-iap');
    _iap = (mod && (mod.default || mod)) as IapModule;
  } catch {
    _iap = null;
  }
  return _iap;
}

let connected = false;

export async function initBilling(): Promise<boolean> {
  const iap = getIap();
  if (!iap?.initConnection) return false;
  try {
    if (!connected) {
      await iap.initConnection();
      connected = true;
    }
    return true;
  } catch {
    return false;
  }
}

export async function endBilling(): Promise<void> {
  const iap = getIap();
  if (!iap?.endConnection) return;
  try {
    if (connected) {
      await iap.endConnection();
      connected = false;
    }
  } catch {
    // ignore
  }
}

function pickPriceLabel(p: any, fallback: string): string {
  if (!p) return fallback;
  return (
    p.displayPrice ||
    p.localizedPrice ||
    p.oneTimePurchaseOfferDetails?.formattedPrice ||
    p.subscriptionOfferDetails?.[0]?.pricingPhases?.pricingPhaseList?.[0]?.formattedPrice ||
    p.price ||
    fallback
  );
}

export async function fetchProProducts(): Promise<ProductInfo[]> {
  const iap = getIap();
  if (!iap) return FALLBACK_PRODUCTS;
  try {
    await initBilling();
    androidOfferTokens.clear();
    let products: any[] = [];
    if (typeof iap.fetchProducts === 'function') {
      // react-native-iap v17: abonelikler type: 'subs' ile gelir.
      const subs = await iap
        .fetchProducts({ skus: PRODUCT_IDS, type: 'subs' })
        .catch(() => []);
      products = [...(subs || [])];
    } else if (typeof iap.getProducts === 'function') {
      products = await iap.getProducts({ skus: PRODUCT_IDS }).catch(() => []);
    }
    if (!products || products.length === 0) return FALLBACK_PRODUCTS;

    const map = new Map<string, any>();
    for (const p of products) {
      const id = p.productId || p.id || p.sku;
      if (!id) continue;
      const key = String(id);
      map.set(key, p);
      const token = extractAndroidOfferToken(p);
      if (token && (PRODUCT_IDS as string[]).includes(key)) {
        androidOfferTokens.set(key as ProductId, token);
      }
    }

    return FALLBACK_PRODUCTS.map((fb) => {
      const p = map.get(fb.id);
      if (!p) return fb;
      const token = androidOfferTokens.get(fb.id);
      return {
        ...fb,
        title: p.title || p.name || fb.title,
        description: p.description || fb.description,
        priceLabel: pickPriceLabel(p, fb.priceLabel),
        ...(token ? { offerToken: token } : {}),
      };
    });
  } catch {
    return FALLBACK_PRODUCTS;
  }
}

/** Yalnızca Play/App Store ödeme akışını başlatır; PRO yetkisi purchase listener ile verilir. */
export async function purchasePro(
  productId: ProductId,
  offerTokenFromScreen?: string,
): Promise<{ started: boolean; message?: string }> {
  const iap = getIap();
  if (Platform.OS === 'web' || !iap?.requestPurchase) {
    return {
      started: false,
      message: 'Satın alma bu ortamda kullanılamıyor. Google Play sürümünden deneyin.',
    };
  }
  try {
    await initBilling();

    if (Platform.OS === 'android') {
      // react-native-iap v17.4.1: aboneliklerde subscriptionOffers zorunludur.
      // offerToken boş olursa Play isteği "Invalid request for Android" ile reddedilir.
      let offerToken =
        nonEmptyToken(offerTokenFromScreen) ?? androidOfferTokens.get(productId);
      if (!offerToken) {
        await fetchProProducts();
        offerToken = androidOfferTokens.get(productId);
      }
      if (!offerToken) {
        return {
          started: false,
          message:
            'Google Play abonelik teklifi (offerToken) alınamadı. İnternet bağlantını kontrol edip lütfen tekrar dene.',
        };
      }

      await iap.requestPurchase({
        type: 'subs',
        request: {
          google: {
            skus: [productId],
            subscriptionOffers: [{ sku: productId, offerToken }],
          },
        },
      });
    } else {
      // iOS tarafı da v17.x platform bazlı request yapısını kullanır.
      await iap.requestPurchase({
        type: 'subs',
        request: { apple: { sku: productId } },
      });
    }

    return { started: true };
  } catch (e: any) {
    const msg = e?.message || String(e);
    if (/cancel/i.test(msg) || e?.code === 'E_USER_CANCELLED') {
      return { started: false, message: 'Satın alma iptal edildi.' };
    }
    if (/Invalid request for Android/i.test(msg) || /offerToken/i.test(msg)) {
      return {
        started: false,
        message:
          'Google Play abonelik isteği geçersiz. Ürün bilgileri yenilenemedi; lütfen tekrar dene.',
      };
    }
    return { started: false, message: msg || 'Satın alma başlatılamadı.' };
  }
}

export async function restorePurchases(): Promise<{ ok: boolean; hasPro: boolean; message?: string }> {
  const iap = getIap();
  if (!iap?.getAvailablePurchases) {
    return { ok: false, hasPro: false, message: 'Satın alımlar bu ortamda geri yüklenemiyor.' };
  }
  try {
    await initBilling();
    const purchases = await iap.getAvailablePurchases();
    const hasPro = (purchases || []).some((p: any) => {
      const id = String(p.productId || p.id || p.sku || '');
      return ENTITLEMENT_PRODUCT_IDS.includes(id) && isGrantedPurchase(p);
    });
    return { ok: true, hasPro };
  } catch (e: any) {
    return { ok: false, hasPro: false, message: e?.message || 'Satın alımlar geri yüklenemedi.' };
  }
}

export function addPurchaseListeners(
  onPurchased: (productId?: string) => void,
  onError: (message: string) => void,
): () => void {
  const iap = getIap();
  if (!iap?.purchaseUpdatedListener || !iap?.purchaseErrorListener) return () => {};
  const sub1 = iap.purchaseUpdatedListener(async (purchase: any) => {
    if (!isGrantedPurchase(purchase)) return;
    try {
      await iap.finishTransaction?.({ purchase, isConsumable: false });
    } catch {
      // ignore
    }
    const id = purchase?.productId || purchase?.id || purchase?.sku;
    onPurchased(id ? String(id) : undefined);
  });
  const sub2 = iap.purchaseErrorListener((error: any) => {
    if (error?.code === 'E_USER_CANCELLED' || /cancel/i.test(error?.message || '')) return;
    onError(error?.message || 'Satın alma sırasında bir sorun oluştu.');
  });
  return () => {
    try {
      sub1.remove();
    } catch {}
    try {
      sub2.remove();
    } catch {}
  };
}
