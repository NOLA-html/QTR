import React, { useState, useEffect, useMemo } from 'react';
import {
  AlertTriangle,
  Monitor,
  Keyboard,
  Mouse,
  Headphones,
  Mic,
  Lock,
  CheckCircle2,
  ArrowLeft,
  ShoppingCart,
  Loader2,
  X,
  Plus,
  Check
} from 'lucide-react';
import { BuilderPart, isVerifiedNonPlaceholderImage } from '../data/builderCatalog.ts';
import { formatAud } from '../utils/pricing.ts';
import { useCart } from '../context/CartContext.tsx';
import { safeFetchJson } from '../utils/safeFetch.ts';

interface PeripheralsWarningModalProps {
  isOpen: boolean;
  onAcknowledge: () => void;
  onCancel?: () => void;
}

const STORAGE_KEY = 'qtr_peripherals_ack_v1';

const PERIPHERAL_CATEGORIES = [
  'monitor',
  'keyboard',
  'mouse',
  'headset',
  'microphone',
  'peripherals',
  'mousepad',
  'speakers',
  'controller'
];

export function isPeripheralsAcknowledged(): boolean {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === 'acknowledged';
  } catch {
    return false;
  }
}

export function setPeripheralsAcknowledged(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, 'acknowledged');
  } catch {}
}

export const PeripheralsWarningModal: React.FC<PeripheralsWarningModalProps> = ({
  isOpen,
  onAcknowledge,
  onCancel
}) => {
  const { addComponentToCart, componentItems } = useCart();
  const [secondsRemaining, setSecondsRemaining] = useState(1);
  const [canDismiss, setCanDismiss] = useState(false);
  const [step, setStep] = useState<'warning' | 'reality_check' | 'recommender'>('warning');

  // Recommender state
  const [loadingPeripherals, setLoadingPeripherals] = useState(false);
  const [peripheralsList, setPeripheralsList] = useState<BuilderPart[]>([]);
  const [categoryTab, setCategoryTab] = useState<'all' | 'monitor' | 'keyboard' | 'mouse' | 'headset' | 'microphone'>('all');
  const [budgetCap, setBudgetCap] = useState<string>('all');
  const [brandFilter, setBrandFilter] = useState<string>('all');
  const [useFilter, setUseFilter] = useState<'all' | 'gaming' | 'productivity' | 'streaming'>('all');

  useEffect(() => {
    if (!isOpen) return;

    setStep('warning');
    setSecondsRemaining(1);
    setCanDismiss(false);

    const interval = setInterval(() => {
      setSecondsRemaining((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          setCanDismiss(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || step !== 'recommender' || peripheralsList.length > 0) return;

    setLoadingPeripherals(true);
    safeFetchJson<any>('/api/catalogue/published')
      .then(({ ok, data }) => {
        if (ok && data?.success && Array.isArray(data.products)) {
          const mapped: BuilderPart[] = data.products
            .filter(
              (p: any) =>
                PERIPHERAL_CATEGORIES.includes(String(p.category || '').toLowerCase()) &&
                Number(p.price ?? p.priceAUD ?? 0) > 0
            )
            .map((p: any) => ({
              id: p.id || p.productId,
              name: p.name || p.model,
              brand: p.brand || p.manufacturer,
              category: p.category,
              platform: 'Both' as const,
              price: Number(p.price ?? p.priceAUD ?? 0),
              image: p.image || p.imageUrl || undefined,
              specs: (p.specs && typeof p.specs === 'object' ? p.specs : p.specifications) || {},
              description:
                p.description ||
                Object.values((p.specs && typeof p.specs === 'object' ? p.specs : p.specifications) || {})
                  .slice(0, 3)
                  .map((v) => String(v))
                  .join(' · ') ||
                'Verified Australian peripheral',
              stockStatus: p.stockStatus || 'in_stock'
            }));
          setPeripheralsList(mapped);
        }
      })
      .catch(() => {})
      .finally(() => setLoadingPeripherals(false));
  }, [isOpen, step, peripheralsList.length]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (onCancel && canDismiss) {
          onCancel();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onCancel, canDismiss]);

  const brands = useMemo(() => {
    const set = new Set(peripheralsList.map((p) => p.brand).filter(Boolean));
    return Array.from(set).sort();
  }, [peripheralsList]);

  const filteredPeripherals = useMemo(() => {
    return peripheralsList.filter((item) => {
      const cat = String(item.category || '').toLowerCase();
      const hayAll = `${item.name} ${item.description || ''} ${Object.values(item.specs || {}).join(' ')} ${cat}`.toLowerCase();
      if (categoryTab !== 'all') {
        if (categoryTab === 'keyboard') {
          if (cat !== 'keyboard' && !/(keyboard|keycap|tkl|mechanical)/i.test(hayAll)) return false;
        } else if (categoryTab === 'mouse') {
          if (cat !== 'mouse' && !/(mouse|superlight|viper|deathadder|cobra|lightspeed)/i.test(hayAll)) return false;
        } else if (categoryTab === 'microphone') {
          if (cat !== 'microphone' && !/(mic|microphone|quadcast|yeti|wave|podmic|nt-usb)/i.test(hayAll)) return false;
        } else if (cat !== categoryTab) {
          return false;
        }
      }
      if (budgetCap !== 'all' && item.price > Number(budgetCap)) return false;
      if (brandFilter !== 'all' && item.brand !== brandFilter) return false;

      if (useFilter !== 'all') {
        if (useFilter === 'gaming') {
          if (!/(gaming|hz|rgb|lightspeed|wireless|mouse|headset|monitor|blackshark|rog|odyssey)/.test(hayAll)) {
            return false;
          }
        } else if (useFilter === 'productivity') {
          if (!/(business|pro|ips|usb|thinkvision|viewfinity|monitor|headset|evolve|keyboard)/.test(hayAll)) {
            return false;
          }
        } else if (useFilter === 'streaming') {
          if (!/(mic|microphone|headset|wireless|usb|audio|monitor)/.test(hayAll)) {
            return false;
          }
        }
      }

      return true;
    });
  }, [peripheralsList, categoryTab, budgetCap, brandFilter, useFilter]);

  if (!isOpen) return null;

  const handleConfirmAndProceed = () => {
    if (step === 'warning' && !canDismiss) return;
    setPeripheralsAcknowledged();
    onAcknowledge();
  };

  const handleSortOutMyself = () => {
    if (onCancel) {
      onCancel();
    } else {
      onAcknowledge();
    }
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="peripherals-warning-title"
      className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-navy/85 p-3 sm:items-center sm:p-6"
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className={`my-auto w-full ${
          step === 'recommender' ? 'max-w-4xl' : 'max-w-2xl'
        } overflow-hidden rounded-lg border-2 border-orange-500 bg-white shadow-2xl transition-all`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="flex items-start justify-between gap-3 border-b border-orange-200 bg-orange-50 px-4 py-4 sm:px-7 sm:py-5">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-[26px] w-[26px] shrink-0 text-orange-600" />
            <div>
              <p className="qtr-label text-orange-700">
                {step === 'warning'
                  ? 'Before adding your PC to cart!'
                  : step === 'reality_check'
                  ? 'Quick heads-up on setup essentials'
                  : 'QTR Peripherals Recommender'}
              </p>
              <h2
                id="peripherals-warning-title"
                className="mt-1 font-heading text-[18px] font-extrabold uppercase leading-tight text-orange-900 sm:text-[23px]"
              >
                {step === 'warning'
                  ? 'Have you remembered your peripherals?'
                  : step === 'reality_check'
                  ? "Just so you know, peripherals aren't cheap!"
                  : 'Pick verified peripherals to add alongside your PC'}
              </h2>
            </div>
          </div>

          {canDismiss && onCancel && (
            <button
              type="button"
              onClick={handleSortOutMyself}
              className="rounded-md p-1.5 text-orange-700 hover:bg-orange-100"
              aria-label="Close peripherals dialog"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* STEP 1: 1-SECOND WARNING */}
        {step === 'warning' && (
          <>
            <div className="px-4 py-5 sm:px-7 sm:py-6">
              <p className="text-[14px] leading-relaxed text-slate-700">
                Your custom-built or prebuilt PC includes the tower computer only.{' '}
                <strong>Peripherals are NOT included</strong>:
              </p>

              <ul className="mt-4 grid gap-2.5 sm:grid-cols-2">
                <li className="flex items-center gap-3 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-3">
                  <Monitor className="h-[17px] w-[17px] shrink-0 text-rose-700" />
                  <span className="text-[13.5px] font-semibold text-rose-900">Monitor</span>
                </li>
                <li className="flex items-center gap-3 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-3">
                  <Keyboard className="h-[17px] w-[17px] shrink-0 text-rose-700" />
                  <span className="text-[13.5px] font-semibold text-rose-900">Keyboard</span>
                </li>
                <li className="flex items-center gap-3 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-3">
                  <Mouse className="h-[17px] w-[17px] shrink-0 text-rose-700" />
                  <span className="text-[13.5px] font-semibold text-rose-900">Mouse</span>
                </li>
                <li className="flex items-center gap-3 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-3">
                  <Headphones className="h-[17px] w-[17px] shrink-0 text-rose-700" />
                  <span className="text-[13.5px] font-semibold text-rose-900">Headphones</span>
                </li>
                <li className="flex items-center gap-3 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-3">
                  <Mic className="h-[17px] w-[17px] shrink-0 text-rose-700" />
                  <span className="text-[13.5px] font-semibold text-rose-900">Microphone</span>
                </li>
              </ul>

              <p className="mt-4 text-[13.5px] leading-relaxed text-slate-700">
                These items must be added or purchased separately. Confirm below if you already have them
                or have budgeted for them, or click <strong>NO, I DIDN&apos;T FACTOR IT IN</strong> for help choosing peripherals without losing your PC.
              </p>
            </div>

            <div className="border-t border-slate-200 bg-slate-50 px-4 py-4 sm:px-7 sm:py-5">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <p className="flex items-center gap-2 text-[12.5px] font-semibold text-slate-600" aria-live="polite">
                  {!canDismiss ? (
                    <>
                      <Lock className="h-[13px] w-[13px] shrink-0 text-slate-400" />
                      <span>Please wait {secondsRemaining} second to confirm.</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span className="text-emerald-700">Ready to confirm.</span>
                    </>
                  )}
                </p>

                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center shrink-0">
                  <button
                    type="button"
                    onClick={() => setStep('reality_check')}
                    className="inline-flex h-11 items-center justify-center whitespace-nowrap rounded-md border border-slate-300 bg-white px-4 font-heading text-[12px] font-bold uppercase tracking-wide text-slate-700 transition hover:bg-slate-100"
                  >
                    NO, I DIDN&apos;T FACTOR IT IN
                  </button>

                  <button
                    type="button"
                    onClick={handleConfirmAndProceed}
                    disabled={!canDismiss}
                    className={`inline-flex h-11 items-center justify-center whitespace-nowrap rounded-md px-5 font-heading text-[12px] font-bold uppercase tracking-wide transition ${
                      canDismiss
                        ? 'cursor-pointer bg-orange-600 text-white hover:bg-orange-700'
                        : 'cursor-not-allowed bg-slate-300 text-slate-500'
                    }`}
                  >
                    {canDismiss ? 'YES, I UNDERSTAND' : `YES, I UNDERSTAND (${secondsRemaining}s)`}
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        {/* STEP 2: REALITY CHECK */}
        {step === 'reality_check' && (
          <>
            <div className="px-4 py-6 sm:px-7 space-y-4">
              <p className="text-[14.5px] leading-relaxed text-slate-700">
                A quality display, mechanical keyboard, low-latency mouse, and headset/microphone can easily add{' '}
                <strong>A$250 to A$900+</strong> to a new desk setup.
              </p>
              <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-[13px] text-amber-950 space-y-1.5">
                <p className="font-bold">Your PC build or prebuilt selection is completely safe.</p>
                <p className="text-amber-900">
                  We won&apos;t discard your selected PC. Would you like us to recommend verified monitors, headsets, mice, and keyboards you can add directly to your cart, or will you sort them out separately?
                </p>
              </div>
            </div>

            <div className="border-t border-slate-200 bg-slate-50 px-4 py-4 sm:px-7 sm:py-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <button
                type="button"
                onClick={() => setStep('warning')}
                className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-600 hover:text-navy"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back</span>
              </button>

              <div className="flex flex-col-reverse sm:flex-row gap-2">
                <button
                  type="button"
                  onClick={handleSortOutMyself}
                  className="inline-flex h-11 items-center justify-center rounded-md border border-slate-300 bg-white px-4 font-heading text-[12px] font-bold uppercase tracking-wide text-slate-700 hover:bg-slate-100"
                >
                  I&apos;LL SORT THEM OUT MYSELF
                </button>
                <button
                  type="button"
                  onClick={() => setStep('recommender')}
                  className="inline-flex h-11 items-center justify-center rounded-md bg-navy px-5 font-heading text-[12px] font-bold uppercase tracking-wide text-white hover:bg-navy-800"
                >
                  I NEED HELP FINDING SOME
                </button>
              </div>
            </div>
          </>
        )}

        {/* STEP 3: PERIPHERALS RECOMMENDER */}
        {step === 'recommender' && (
          <>
            <div className="px-4 py-4 sm:px-7 space-y-4 max-h-[68vh] overflow-y-auto">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-slate-600">
                <span>
                  Add verified peripherals directly to your cart — your selected PC remains preserved.
                </span>
                <span className="font-semibold text-navy">PC components sourced from Centre Com.</span>
              </div>

              {/* Category Tabs & Filters */}
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'all', label: 'All Peripherals' },
                  { id: 'monitor', label: 'Monitor' },
                  { id: 'keyboard', label: 'Keyboard' },
                  { id: 'mouse', label: 'Mouse' },
                  { id: 'headset', label: 'Headphones' },
                  { id: 'microphone', label: 'Microphone' }
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCategoryTab(tab.id as any)}
                    className={`rounded-md px-3 py-1.5 text-[12px] font-semibold transition ${
                      categoryTab === tab.id
                        ? 'bg-navy text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="grid gap-2.5 sm:grid-cols-3 bg-slate-50 p-3 rounded-md border border-slate-200">
                <div>
                  <label className="block text-[10.5px] font-semibold uppercase text-slate-500 mb-1">
                    Budget Cap
                  </label>
                  <select
                    value={budgetCap}
                    onChange={(e) => setBudgetCap(e.target.value)}
                    className="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-[12px] text-navy"
                  >
                    <option value="all">Any price</option>
                    <option value="100">Under A$100</option>
                    <option value="250">Under A$250</option>
                    <option value="500">Under A$500</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10.5px] font-semibold uppercase text-slate-500 mb-1">
                    Brand
                  </label>
                  <select
                    value={brandFilter}
                    onChange={(e) => setBrandFilter(e.target.value)}
                    className="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-[12px] text-navy"
                  >
                    <option value="all">All brands</option>
                    {brands.map((b) => (
                      <option key={b} value={b}>{b}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10.5px] font-semibold uppercase text-slate-500 mb-1">
                    Intended Use
                  </label>
                  <select
                    value={useFilter}
                    onChange={(e) => setUseFilter(e.target.value as any)}
                    className="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-[12px] text-navy"
                  >
                    <option value="all">All setups</option>
                    <option value="gaming">Gaming</option>
                    <option value="productivity">Productivity / Office</option>
                    <option value="streaming">Streaming / Content</option>
                  </select>
                </div>
              </div>

              {loadingPeripherals ? (
                <div className="py-12 flex items-center justify-center gap-2 text-slate-500 text-sm">
                  <Loader2 className="h-5 w-5 animate-spin text-brand-blue" />
                  <span>Loading verified peripherals catalogue...</span>
                </div>
              ) : filteredPeripherals.length === 0 ? (
                <div className="py-10 text-center rounded-md border border-slate-200 bg-slate-50 space-y-2">
                  <p className="text-[13.5px] font-semibold text-navy">
                    No published peripherals match those filters right now.
                  </p>
                  <p className="text-[12px] text-slate-500">
                    Try clearing your filters or switching to Monitor / Headphones, or continue directly with your PC build.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setCategoryTab('all');
                      setBudgetCap('all');
                      setBrandFilter('all');
                      setUseFilter('all');
                    }}
                    className="inline-flex h-8 items-center rounded-md border border-slate-300 bg-white px-3 text-[12px] font-semibold text-navy hover:bg-slate-100"
                  >
                    Clear filters
                  </button>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {filteredPeripherals.map((item) => {
                    const inCart = componentItems.find((ci) => ci.part.id === item.id);
                    return (
                      <div
                        key={item.id}
                        className="flex items-center gap-3 rounded-md border border-slate-200 bg-white p-3 hover:border-slate-300"
                      >
                        {isVerifiedNonPlaceholderImage(item.image) && (
                          <img
                            src={item.image}
                            alt={item.name}
                            className="h-14 w-14 shrink-0 rounded border border-slate-200 bg-white object-contain p-1"
                            loading="lazy"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-brand-blue">
                            {item.brand} · {item.category}
                          </div>
                          <div className="truncate text-[13px] font-bold text-navy">{item.name}</div>
                          <div className="truncate text-[11px] text-slate-500">
                            {item.specs && typeof item.specs === 'object'
                              ? Object.values(item.specs).filter(Boolean).slice(0, 3).join(' · ') || item.description
                              : item.description}
                          </div>
                          <div className="mt-1.5 flex items-center justify-between gap-2">
                            <span className="font-heading text-[14px] font-extrabold text-navy">
                              {formatAud(item.price)}
                            </span>
                            <button
                              type="button"
                              onClick={() => addComponentToCart(item, 1)}
                              className={`inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-[11.5px] font-semibold transition ${
                                inCart
                                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                  : 'bg-navy text-white hover:bg-navy-800'
                              }`}
                            >
                              {inCart ? (
                                <>
                                  <Check className="h-3.5 w-3.5" />
                                  <span>Added ({inCart.quantity})</span>
                                </>
                              ) : (
                                <>
                                  <Plus className="h-3.5 w-3.5" />
                                  <span>Add to cart</span>
                                </>
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="border-t border-slate-200 bg-slate-50 px-4 py-4 sm:px-7 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setStep('reality_check')}
                  className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-600 hover:text-navy"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back</span>
                </button>
                <span className="text-[12px] text-slate-500">
                  {componentItems.length > 0
                    ? `${componentItems.reduce((s, i) => s + i.quantity, 0)} extra item(s) added to cart.`
                    : 'No peripherals added yet.'}
                </span>
              </div>

              <div className="flex flex-col-reverse sm:flex-row gap-2">
                <button
                  type="button"
                  onClick={handleSortOutMyself}
                  className="inline-flex h-10 items-center justify-center rounded-md border border-slate-300 bg-white px-4 font-heading text-[11.5px] font-bold uppercase tracking-wide text-slate-700 hover:bg-slate-100"
                >
                  I&apos;LL SORT THEM OUT MYSELF
                </button>
                <button
                  type="button"
                  onClick={handleConfirmAndProceed}
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-orange-600 px-5 font-heading text-[12px] font-bold uppercase tracking-wide text-white hover:bg-orange-700"
                >
                  <ShoppingCart className="h-3.5 w-3.5" />
                  <span>Done — Add PC &amp; Continue</span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
