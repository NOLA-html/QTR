import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  CustomPcProduct,
  THREE_CUSTOM_PCS,
  getCustomPcById,
  DEFAULT_SHIPPING_CONFIG,
  DEFAULT_ASSEMBLY_PACKAGES,
  ShippingConfig,
  AssemblyPackage,
  calculatePcOrderPricing,
  normalizeAssemblyPackageId
} from '../utils/pricing.ts';
import { BuilderPart } from '../data/builderCatalog.ts';
import { safeFetchJson } from '../utils/safeFetch.ts';
import {
  fetchShippingConfigFromFirestore,
  fetchAssemblyPackagesFromFirestore
} from '../utils/firestoreSync.ts';

export interface CartItem {
  pc: CustomPcProduct;
  buildServiceId: string;
  quantity: number;
}

export interface ComponentCartItem {
  part: BuilderPart;
  quantity: number;
}

interface CartContextType {
  cartItem: CartItem | null;
  componentItems: ComponentCartItem[];
  totalItemCount: number;
  buildServiceId: string;
  deliveryMethodId: 'pickup' | 'normal' | 'express';
  shippingConfig: ShippingConfig;
  assemblyPackages: AssemblyPackage[];
  prebuiltsCatalog: CustomPcProduct[];
  prebuiltsLoaded: boolean;
  isCartOpen: boolean;
  openCart: () => void;
  closeCart: () => void;
  addToCart: (pcOrId: string | CustomPcProduct, buildServiceId?: string, openDrawer?: boolean) => void;
  updatePcQuantity: (quantity: number) => void;
  removeFromCart: () => void;
  addComponentToCart: (part: BuilderPart, quantity?: number) => void;
  updateComponentQty: (partId: string, quantity: number) => void;
  removeComponentFromCart: (partId: string) => void;
  clearCart: () => void;
  updateBuildService: (buildServiceId: string) => void;
  updateDeliveryMethod: (deliveryMethodId: 'pickup' | 'normal' | 'express') => void;
  pricing: ReturnType<typeof calculatePcOrderPricing> | null;
  refreshShippingConfig: () => Promise<void>;
  refreshAssemblyPackages: () => Promise<void>;
  refreshPrebuilts: () => Promise<void>;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

const STORAGE_KEY_PC = 'qtr_cart_pc_id';
const STORAGE_KEY_PC_SNAPSHOT = 'qtr_cart_pc_snapshot';
const STORAGE_KEY_PC_QTY = 'qtr_cart_pc_qty';
const STORAGE_KEY_BUILD = 'qtr_cart_build_id';
const STORAGE_KEY_DELIVERY = 'qtr_cart_delivery_id';
const STORAGE_KEY_COMPONENTS = 'qtr_cart_components';

export const CartProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [pcId, setPcId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_PC) || null;
    } catch {
      return null;
    }
  });

  const [pcSnapshot, setPcSnapshot] = useState<CustomPcProduct | null>(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY_PC_SNAPSHOT);
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  });

  const [prebuiltsCatalog, setPrebuiltsCatalog] = useState<CustomPcProduct[]>(THREE_CUSTOM_PCS);
  const [prebuiltsLoaded, setPrebuiltsLoaded] = useState(false);

  const [pcQuantity, setPcQuantity] = useState<number>(() => {
    try {
      const q = Number(localStorage.getItem(STORAGE_KEY_PC_QTY) || '1');
      return q >= 1 ? q : 1;
    } catch {
      return 1;
    }
  });

  const [componentItems, setComponentItems] = useState<ComponentCartItem[]>(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY_COMPONENTS);
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });

  const [buildServiceId, setBuildServiceId] = useState<string>(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY_BUILD);
      return normalizeAssemblyPackageId(stored);
    } catch {
      return 'minimum';
    }
  });

  const [deliveryMethodId, setDeliveryMethodId] = useState<'pickup' | 'normal' | 'express'>(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY_DELIVERY);
      if (stored === 'normal' || stored === 'express' || stored === 'pickup') return stored;
      return 'pickup';
    } catch {
      return 'pickup';
    }
  });

  const [shippingConfig, setShippingConfig] = useState<ShippingConfig>(DEFAULT_SHIPPING_CONFIG);
  const [assemblyPackages, setAssemblyPackages] = useState<AssemblyPackage[]>(DEFAULT_ASSEMBLY_PACKAGES);
  const [isCartOpen, setIsCartOpen] = useState(false);

  const refreshShippingConfig = async () => {
    const [res, fsConfig] = await Promise.all([
      safeFetchJson('/api/config/shipping'),
      fetchShippingConfigFromFirestore()
    ]);
    const apiConfig = res.ok && res.data?.success ? res.data.config : null;
    if (fsConfig && apiConfig) {
      const fsTime = fsConfig.updatedAt ? Date.parse(String(fsConfig.updatedAt)) || 0 : 0;
      const apiTime = apiConfig.updatedAt ? Date.parse(String(apiConfig.updatedAt)) || 0 : 0;
      const chosen = fsTime >= apiTime ? fsConfig : apiConfig;
      setShippingConfig({ ...DEFAULT_SHIPPING_CONFIG, ...chosen });
    } else if (fsConfig) {
      setShippingConfig({ ...DEFAULT_SHIPPING_CONFIG, ...fsConfig });
    } else if (apiConfig) {
      setShippingConfig(apiConfig);
    }
  };

  const refreshAssemblyPackages = async () => {
    const [res, fsPackages] = await Promise.all([
      safeFetchJson('/api/config/assembly-packages'),
      fetchAssemblyPackagesFromFirestore()
    ]);
    const apiPackages =
      res.ok && res.data?.success && Array.isArray(res.data.packages) && res.data.packages.length > 0
        ? res.data.packages
        : [];
    if (fsPackages.length > 0) {
      const byId = new Map<string, any>();
      apiPackages.forEach((p: any) => byId.set(p.id, p));
      DEFAULT_ASSEMBLY_PACKAGES.forEach((p) => {
        if (!byId.has(p.id)) byId.set(p.id, p);
      });
      fsPackages.forEach((p: any) => {
        const existing = byId.get(p.id) || {};
        byId.set(p.id, { ...existing, ...p });
      });
      const merged = Array.from(byId.values())
        .filter((p) => p.enabled !== false)
        .sort((a, b) => Number(a.optionNumber || 99) - Number(b.optionNumber || 99));
      if (merged.length > 0) {
        setAssemblyPackages(merged);
        return;
      }
    }
    if (apiPackages.length > 0) {
      setAssemblyPackages(apiPackages);
    }
  };

  const refreshPrebuilts = async () => {
    const res = await safeFetchJson('/api/prebuilts');
    const list = res.data?.products || res.data?.prebuilts;
    if (res.ok && res.data?.success && Array.isArray(list)) {
      setPrebuiltsCatalog(list);
      setPrebuiltsLoaded(true);
    }
  };

  useEffect(() => {
    refreshShippingConfig();
    refreshAssemblyPackages();
    refreshPrebuilts();
  }, []);

  const persistComponents = (items: ComponentCartItem[]) => {
    setComponentItems(items);
    try {
      localStorage.setItem(STORAGE_KEY_COMPONENTS, JSON.stringify(items));
    } catch {}
  };

  const addToCart = (
    pcOrId: string | CustomPcProduct,
    preferredBuildService: string = 'minimum',
    openDrawer = false
  ) => {
    const normalizedService = normalizeAssemblyPackageId(preferredBuildService);
    const resolvedId = typeof pcOrId === 'string' ? pcOrId : pcOrId.id;
    const resolvedObj =
      typeof pcOrId === 'string'
        ? prebuiltsCatalog.find((p) => p.id.toLowerCase() === resolvedId.toLowerCase()) ||
          getCustomPcById(resolvedId) ||
          null
        : pcOrId;

    setPcId(resolvedId);
    setPcSnapshot(resolvedObj);
    setPcQuantity(1);
    setBuildServiceId(normalizedService);
    try {
      localStorage.setItem(STORAGE_KEY_PC, resolvedId);
      if (resolvedObj) {
        localStorage.setItem(STORAGE_KEY_PC_SNAPSHOT, JSON.stringify(resolvedObj));
      } else {
        localStorage.removeItem(STORAGE_KEY_PC_SNAPSHOT);
      }
      localStorage.setItem(STORAGE_KEY_PC_QTY, '1');
      localStorage.setItem(STORAGE_KEY_BUILD, normalizedService);
    } catch {}
    if (openDrawer) setIsCartOpen(true);
  };

  const updatePcQuantity = (qty: number) => {
    if (qty <= 0) {
      removeFromCart();
      return;
    }
    setPcQuantity(qty);
    try {
      localStorage.setItem(STORAGE_KEY_PC_QTY, String(qty));
    } catch {}
  };

  const removeFromCart = () => {
    setPcId(null);
    setPcSnapshot(null);
    setPcQuantity(1);
    try {
      localStorage.removeItem(STORAGE_KEY_PC);
      localStorage.removeItem(STORAGE_KEY_PC_SNAPSHOT);
      localStorage.removeItem(STORAGE_KEY_PC_QTY);
      localStorage.removeItem(STORAGE_KEY_BUILD);
    } catch {}
  };

  const addComponentToCart = (part: BuilderPart, quantity = 1) => {
    const existing = componentItems.find((i) => i.part.id === part.id);
    if (existing) {
      persistComponents(
        componentItems.map((i) => (i.part.id === part.id ? { ...i, quantity: i.quantity + quantity } : i))
      );
    } else {
      persistComponents([...componentItems, { part, quantity }]);
    }
  };

  const updateComponentQty = (partId: string, quantity: number) => {
    if (quantity <= 0) {
      removeComponentFromCart(partId);
      return;
    }
    persistComponents(componentItems.map((i) => (i.part.id === partId ? { ...i, quantity } : i)));
  };

  const removeComponentFromCart = (partId: string) => {
    persistComponents(componentItems.filter((i) => i.part.id !== partId));
  };

  const clearCart = () => {
    removeFromCart();
    persistComponents([]);
  };

  const updateBuildService = (newServiceId: string) => {
    const normalized = normalizeAssemblyPackageId(newServiceId);
    setBuildServiceId(normalized);
    try {
      localStorage.setItem(STORAGE_KEY_BUILD, normalized);
    } catch {}
  };

  const updateDeliveryMethod = (newDeliveryId: 'pickup' | 'normal' | 'express') => {
    setDeliveryMethodId(newDeliveryId);
    try {
      localStorage.setItem(STORAGE_KEY_DELIVERY, newDeliveryId);
    } catch {}
  };

  const selectedPc: CustomPcProduct | null = pcId
    ? prebuiltsCatalog.find((p) => p.id.toLowerCase() === pcId.toLowerCase()) ||
      getCustomPcById(pcId) ||
      (pcSnapshot && pcSnapshot.id === pcId ? pcSnapshot : null)
    : null;

  const cartItem: CartItem | null = selectedPc
    ? {
        pc: selectedPc,
        buildServiceId,
        quantity: pcQuantity
      }
    : null;

  const pricing = selectedPc
    ? calculatePcOrderPricing(selectedPc, buildServiceId, deliveryMethodId, shippingConfig, assemblyPackages)
    : null;

  const totalItemCount =
    (cartItem ? cartItem.quantity : 0) + componentItems.reduce((sum, item) => sum + item.quantity, 0);

  return (
    <CartContext.Provider
      value={{
        cartItem,
        componentItems,
        totalItemCount,
        buildServiceId,
        deliveryMethodId,
        shippingConfig,
        assemblyPackages,
        prebuiltsCatalog,
        prebuiltsLoaded,
        isCartOpen,
        openCart: () => setIsCartOpen(true),
        closeCart: () => setIsCartOpen(false),
        addToCart,
        updatePcQuantity,
        removeFromCart,
        addComponentToCart,
        updateComponentQty,
        removeComponentFromCart,
        clearCart,
        updateBuildService,
        updateDeliveryMethod,
        pricing,
        refreshShippingConfig,
        refreshAssemblyPackages,
        refreshPrebuilts
      }}
    >
      {children}
    </CartContext.Provider>
  );
};

export function useCart() {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
}
