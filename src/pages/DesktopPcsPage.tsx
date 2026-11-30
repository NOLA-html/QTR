import React, { useState, useMemo } from 'react';
import {
  ArrowRight,
  ChevronRight,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  Wrench,
  X,
  CheckCircle2,
  AlertTriangle
} from 'lucide-react';
import {
  THREE_CUSTOM_PCS,
  CustomPcProduct,
  formatAud,
  getPrebuiltPricingBreakdown
} from '../utils/pricing.ts';
import { useCart } from '../context/CartContext.tsx';
import { PeripheralsWarningModal } from '../components/PeripheralsWarningModal.tsx';

interface DesktopPcsPageProps {
  selectedSlug?: string;
  onNavigate: (page: string, params?: Record<string, string>) => void;
  onNavigateToCheckout?: (pcId?: string) => void;
}

const TIER_TABS = ['All', 'Budget', 'Mid-range', 'High performance', 'Specialist'] as const;

const USE_CASE_TAGS = [
  'Gaming',
  'Video editing',
  'Streaming',
  'Content creation',
  'Programming / Dev',
  'Productivity',
  'Home & Office'
] as const;

const RAM_FILTERS = ['16 GB', '32 GB', '64 GB'];
const STORAGE_FILTERS = ['500 GB', '512 GB', '1 TB', '2 TB'];
const RESOLUTION_FILTERS = ['1080p', '1440p', '1440p high refresh / 4K'] as const;

function getPricingStatusBadge(status?: string) {
  switch (status) {
    case 'Live verified':
      return {
        label: 'Live verified',
        cls: 'border-emerald-200 bg-emerald-50 text-emerald-800',
        dot: 'bg-emerald-500'
      };
    case 'Recently verified':
      return {
        label: 'Recently verified',
        cls: 'border-sky-200 bg-sky-50 text-sky-800',
        dot: 'bg-sky-500'
      };
    case 'Needs manual review':
    case 'Unavailable':
      return {
        label: status,
        cls: 'border-amber-200 bg-amber-50 text-amber-800',
        dot: 'bg-amber-500'
      };
    default:
      return {
        label: 'Verified catalogue',
        cls: 'border-emerald-200 bg-emerald-50 text-emerald-800',
        dot: 'bg-emerald-500'
      };
  }
}

export const DesktopPcsPage: React.FC<DesktopPcsPageProps> = ({
  selectedSlug,
  onNavigate,
  onNavigateToCheckout
}) => {
  const { addToCart, buildServiceId, prebuiltsCatalog } = useCart();

  const systemsList: CustomPcProduct[] =
    prebuiltsCatalog && prebuiltsCatalog.length > 0 ? prebuiltsCatalog : THREE_CUSTOM_PCS;

  // Filters state
  const [selectedTier, setSelectedTier] = useState<string>('All');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [availability, setAvailability] = useState<'all' | 'available' | 'in_development'>('all');
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [selectedRams, setSelectedRams] = useState<string[]>([]);
  const [selectedStorages, setSelectedStorages] = useState<string[]>([]);
  const [selectedResolutions, setSelectedResolutions] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'featured' | 'price_asc' | 'price_desc'>('featured');
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Peripherals warning triggered ONLY when user clicks "Add to cart"
  const [pendingAddToCartPc, setPendingAddToCartPc] = useState<CustomPcProduct | null>(null);

  // If viewing detail route (/prebuilt-pcs/:slug)
  const detailPc: CustomPcProduct | undefined = selectedSlug
    ? systemsList.find(
        (pc) =>
          pc.id.toLowerCase() === selectedSlug.toLowerCase() ||
          pc.name.toLowerCase().replace(/\s+/g, '-') === selectedSlug.toLowerCase()
      )
    : undefined;

  const toggleArr = (arr: string[], val: string, setter: (next: string[]) => void) => {
    setter(arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val]);
  };

  const clearAllFilters = () => {
    setSelectedTier('All');
    setSelectedTags([]);
    setAvailability('all');
    setMinPrice('');
    setMaxPrice('');
    setSelectedRams([]);
    setSelectedStorages([]);
    setSelectedResolutions([]);
    setSearchQuery('');
  };

  const tierCounts = useMemo(() => {
    const counts: Record<string, number> = { All: systemsList.length };
    for (const pc of systemsList) {
      const tier = pc.categoryTier || 'Mid-range';
      counts[tier] = (counts[tier] || 0) + 1;
    }
    return counts;
  }, [systemsList]);

  const filteredSystems = useMemo(() => {
    let list = systemsList.filter((pc) => {
      if (selectedTier !== 'All') {
        const tier = pc.categoryTier || '';
        if (tier.toLowerCase() !== selectedTier.toLowerCase()) return false;
      }

      if (selectedTags.length > 0) {
        const tags = (pc.useCaseTags || []).map((t) => t.toLowerCase());
        const matchesAny = selectedTags.some((t) => tags.includes(t.toLowerCase()));
        if (!matchesAny) return false;
      }

      if (availability !== 'all' && (pc.availability || 'available') !== availability) return false;
      if (minPrice && pc.basePrice < Number(minPrice)) return false;
      if (maxPrice && pc.basePrice > Number(maxPrice)) return false;

      if (
        selectedRams.length > 0 &&
        !selectedRams.some(
          (r) =>
            pc.specsSummary.ram.includes(r.replace(' ', '')) ||
            pc.specsSummary.ram.includes(r)
        )
      ) {
        return false;
      }

      if (
        selectedStorages.length > 0 &&
        !selectedStorages.some(
          (s) =>
            pc.specsSummary.storage.includes(s.replace(' ', '')) ||
            pc.specsSummary.storage.includes(s)
        )
      ) {
        return false;
      }

      if (selectedResolutions.length > 0 && !selectedResolutions.includes(pc.resolution || '')) {
        return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${pc.name} ${pc.tagline} ${pc.specsSummary.cpu} ${pc.specsSummary.gpu} ${(pc.useCaseTags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });

    if (sortBy === 'price_asc') {
      list = [...list].sort((a, b) => a.basePrice - b.basePrice);
    } else if (sortBy === 'price_desc') {
      list = [...list].sort((a, b) => b.basePrice - a.basePrice);
    }
    return list;
  }, [
    systemsList,
    selectedTier,
    selectedTags,
    availability,
    minPrice,
    maxPrice,
    selectedRams,
    selectedStorages,
    selectedResolutions,
    searchQuery,
    sortBy
  ]);

  const confirmAndAddPcToCart = () => {
    if (!pendingAddToCartPc) return;
    const chosenPc = pendingAddToCartPc;
    setPendingAddToCartPc(null);
    addToCart(chosenPc, buildServiceId || 'minimum', false);
    if (onNavigateToCheckout) {
      onNavigateToCheckout(chosenPc.id);
    } else {
      onNavigate('cart');
    }
  };

  // DETAIL VIEW (/prebuilt-pcs/:slug)
  if (selectedSlug) {
    if (!detailPc) {
      return (
        <div className="qtr-wrap py-16 text-center">
          <h1 className="font-heading text-[26px] font-bold text-navy">System not found</h1>
          <p className="mt-2 text-[14px] text-slate-600">That prebuilt system could not be located.</p>
          <button
            type="button"
            onClick={() => onNavigate('prebuilt-pcs')}
            className="mt-6 inline-flex h-11 items-center gap-2 rounded-md bg-navy px-5 text-[13px] font-semibold text-white hover:bg-navy-800"
          >
            Back to Prebuilt PCs
          </button>
        </div>
      );
    }

    const breakdown = getPrebuiltPricingBreakdown(detailPc.basePrice);
    const statusBadge = getPricingStatusBadge(detailPc.pricingStatus);
    const cpuShort = detailPc.specsSummary.cpu.split('—')[0].trim();
    const gpuShort = detailPc.specsSummary.gpu.replace('Infinity 2 OC ', '').replace('GDDR6', '').trim();
    const ramShort = detailPc.specsSummary.ram.includes('64GB')
      ? '64 GB'
      : detailPc.specsSummary.ram.includes('32GB')
      ? '32 GB'
      : '16 GB';
    const storageShort = detailPc.specsSummary.storage.includes('2TB')
      ? '2 TB'
      : detailPc.specsSummary.storage.includes('1TB')
      ? '1 TB'
      : '512 GB';

    const specRows = [
      { label: 'Processor', value: detailPc.specsSummary.cpu },
      { label: 'CPU cooler', value: detailPc.specsSummary.cooler },
      { label: 'Motherboard', value: detailPc.specsSummary.motherboard },
      { label: 'Memory', value: detailPc.specsSummary.ram },
      { label: 'Graphics', value: detailPc.specsSummary.gpu },
      { label: 'Storage', value: detailPc.specsSummary.storage },
      { label: 'Case', value: detailPc.specsSummary.case },
      { label: 'Power supply', value: detailPc.specsSummary.psu },
      { label: 'Operating system', value: detailPc.specsSummary.os },
      { label: 'Networking', value: detailPc.specsSummary.networking || 'Gigabit Ethernet on the motherboard' }
    ];

    return (
      <div>
        <PeripheralsWarningModal
          isOpen={Boolean(pendingAddToCartPc)}
          onAcknowledge={confirmAndAddPcToCart}
          onCancel={() => setPendingAddToCartPc(null)}
        />

        <div className="border-b border-slate-200 bg-white">
          <div className="qtr-wrap py-10 sm:py-14">
            <nav
              aria-label="Breadcrumb"
              className="mb-5 flex flex-wrap items-center gap-1 text-[11.5px] text-slate-500"
            >
              <a
                href="/"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate('home');
                }}
                className="hover:text-brand-blue"
              >
                Home
              </a>
              <span className="flex items-center gap-1">
                <ChevronRight className="w-[11px] h-[11px] text-slate-400" />
                <a
                  href="/prebuilt-pcs"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('prebuilt-pcs');
                  }}
                  className="hover:text-brand-blue"
                >
                  Prebuilt PCs
                </a>
              </span>
              <span className="flex items-center gap-1">
                <ChevronRight className="w-[11px] h-[11px] text-slate-400" />
                <span className="text-slate-700">{detailPc.name}</span>
              </span>
            </nav>

            <div className="flex flex-wrap items-center gap-3">
              <span className="h-[2px] w-8 bg-brand-blue" />
              <span className="qtr-label text-brand-blue">
                {detailPc.categoryTier || detailPc.tier} · Qwick Tech Repairs
              </span>
            </div>

            <h1 className="mt-4 max-w-3xl text-[32px] font-extrabold leading-[1.1] text-navy sm:text-[42px]">
              {detailPc.name}
            </h1>
            <p className="mt-4 max-w-2xl text-[14.5px] leading-relaxed text-slate-600">
              {detailPc.shortDescription || detailPc.tagline}
            </p>
            {(detailPc.useCaseTags && detailPc.useCaseTags.length > 0) && (
              <div className="mt-4 flex flex-wrap gap-1.5">
                {detailPc.useCaseTags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="qtr-wrap grid gap-10 py-10 sm:py-12 lg:grid-cols-[1.55fr_1fr] lg:gap-12">
          <div className="min-w-0 space-y-10">
            {detailPc.image && (
              <div className="overflow-hidden rounded-md border border-slate-200 bg-white">
                <div className="aspect-[4/3] w-full overflow-hidden flex items-center justify-center p-4">
                  <img
                    src={detailPc.image}
                    alt={`${detailPc.name} desktop system`}
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-slate-200 bg-slate-200 sm:grid-cols-4">
              <div className="bg-white px-4 py-3.5">
                <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Processor</p>
                <p className="mt-1 font-heading text-[13.5px] font-bold text-navy">{cpuShort}</p>
              </div>
              <div className="bg-white px-4 py-3.5">
                <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Graphics</p>
                <p className="mt-1 font-heading text-[13.5px] font-bold text-navy">{gpuShort}</p>
              </div>
              <div className="bg-white px-4 py-3.5">
                <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Memory</p>
                <p className="mt-1 font-heading text-[13.5px] font-bold text-navy">{ramShort}</p>
              </div>
              <div className="bg-white px-4 py-3.5">
                <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Storage</p>
                <p className="mt-1 font-heading text-[13.5px] font-bold text-navy">{storageShort}</p>
              </div>
            </div>

            {detailPc.swapSuggestions && detailPc.swapSuggestions.length > 0 && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-4 space-y-1.5">
                <div className="flex items-center gap-2 text-amber-900 font-bold text-xs">
                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                  <span>Compatible Part Swap Notice</span>
                </div>
                <ul className="list-disc pl-5 text-xs text-amber-900 space-y-1">
                  {detailPc.swapSuggestions.map((s, idx) => (
                    <li key={idx}>
                      {s.category.toUpperCase()}: {s.missingPartName} → Suggested compatible alternative:{' '}
                      <strong>{s.suggestedPartName}</strong> ({formatAud(s.suggestedPriceAUD)}) — {s.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <h2 className="font-heading text-[20px] font-bold text-navy">About this build</h2>
              <p className="mt-3 whitespace-pre-line text-[14.5px] leading-[1.75] text-slate-700">
                {(detailPc.aboutParagraphs && detailPc.aboutParagraphs.join('\n\n')) || detailPc.description}
              </p>
            </div>

            <div>
              <h2 className="font-heading text-[20px] font-bold text-navy">What&apos;s inside</h2>
              <p className="mt-2 text-[13px] text-slate-600">
                Every part is listed by name. PC components sourced from Centre Com.
              </p>

              <div className="mt-5 space-y-4">
                {detailPc.components.map((comp, idx) => (
                  <div key={idx} className="rounded-md border border-slate-200 p-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-brand-blue">
                          {comp.category}
                        </p>
                        <p className="mt-1 font-heading text-[13.5px] font-bold text-navy">{comp.name}</p>
                      </div>
                      <span className="shrink-0 font-heading text-[13.5px] font-bold text-navy">
                        {comp.price === 0 ? 'Included' : formatAud(comp.price)}
                      </span>
                    </div>
                    {comp.specNote && (
                      <p className="mt-2 text-[12.5px] leading-relaxed text-slate-600">{comp.specNote}</p>
                    )}
                    {comp.plainNote && (
                      <p className="mt-2 border-l-2 border-slate-200 pl-3 text-[12.5px] leading-relaxed text-slate-700">
                        {comp.plainNote}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-4 space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-[13px] font-semibold text-slate-700">Component subtotal (parts &amp; OS)</span>
                <span className="font-heading text-[16px] font-extrabold text-navy">
                  {formatAud(breakdown.partsSubtotal)}
                </span>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-[13px] font-semibold text-slate-700">
                  Option 3 Max Assembly &amp; Full Stress-Test Package
                </span>
                <span className="font-heading text-[14px] font-bold text-slate-800">
                  +{formatAud(breakdown.maxAssemblyFee)}
                </span>
              </div>
              <div className="border-t border-slate-200 pt-2 flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-[13.5px] font-bold text-navy">
                  Fully assembled price (Option 3 Max)
                </span>
                <span className="font-heading text-[18px] font-extrabold text-brand-blue">
                  {formatAud(breakdown.assembledMaxPrice)}
                </span>
              </div>
              <p className="text-[11.5px] leading-relaxed text-slate-600">
                Includes the Windows 11 Home licence where listed. Minimum Assembly (A$100) and Medium Assembly (A$150) options are also selectable at checkout.
              </p>
            </div>

            <div>
              <h2 className="font-heading text-[20px] font-bold text-navy">Full specifications</h2>
              <div className="mt-4 overflow-hidden rounded-md border border-slate-200">
                <dl>
                  {specRows.map((row, idx) => (
                    <div
                      key={row.label}
                      className={`grid grid-cols-1 gap-1 border-b border-slate-100 px-4 py-3 last:border-b-0 sm:grid-cols-[210px_1fr] sm:gap-5 ${
                        idx % 2 === 0 ? 'bg-white' : 'bg-slate-50'
                      }`}
                    >
                      <dt className="text-[12px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                        {row.label}
                      </dt>
                      <dd className="text-[13.5px] leading-relaxed text-slate-800">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>
          </div>

          <aside className="lg:sticky lg:top-[84px] lg:h-fit">
            <div className="rounded-md border border-slate-200 bg-white p-6">
              <div className="space-y-2">
                <div>
                  <span className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 block">
                    Fully Assembled (Up to Option 3 +A$250)
                  </span>
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="font-heading text-[26px] font-extrabold text-navy">
                      {formatAud(breakdown.assembledMaxPrice)}
                    </span>
                    <span className="text-[11px] font-medium text-slate-500">AUD inc. GST</span>
                  </div>
                </div>
                <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-[12px] flex items-center justify-between">
                  <span className="text-slate-600">Component subtotal:</span>
                  <strong className="font-heading text-navy">{formatAud(breakdown.partsSubtotal)}</strong>
                </div>
              </div>

              <p className="mt-2.5 text-[11.5px] font-medium leading-relaxed text-slate-600">
                Choose Minimum (+A$100), Medium (+A$150), or Maximum (+A$250) assembly at checkout. PC components sourced from Centre Com.
              </p>

              <div className="mt-4 flex flex-wrap gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 text-[11px] font-semibold ${statusBadge.cls}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${statusBadge.dot}`} />
                  {statusBadge.label}
                </span>
                {detailPc.resolution && (
                  <span className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700">
                    {detailPc.resolution}
                  </span>
                )}
                <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-800">
                  <CheckCircle2 className="h-3 w-3" />
                  Compatibility verified
                </span>
              </div>

              <div className="mt-5 space-y-2.5">
                <button
                  type="button"
                  onClick={() => setPendingAddToCartPc(detailPc)}
                  className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-md bg-navy px-4 py-2 text-[13.5px] font-semibold text-white shadow transition-colors hover:bg-navy-800"
                >
                  <ShoppingCart className="w-4 h-4" />
                  Add to cart
                </button>
                <a
                  href="/builder"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('builder');
                  }}
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-md border border-slate-300 text-[13px] font-semibold text-navy transition hover:bg-slate-50"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  Build something similar
                </a>
              </div>

              <div className="mt-6 border-t border-slate-200 pt-4">
                <p className="qtr-label text-slate-500">What happens next</p>
                <ol className="mt-3 space-y-2.5 text-[12.5px] leading-relaxed text-slate-700">
                  <li className="flex gap-2">
                    <span className="font-mono text-[11px] text-brand-blue">01</span> We confirm the specification and
                    price with you.
                  </li>
                  <li className="flex gap-2">
                    <span className="font-mono text-[11px] text-brand-blue">02</span> The system is assembled, cabled and
                    stress tested.
                  </li>
                  <li className="flex gap-2">
                    <span className="font-mono text-[11px] text-brand-blue">03</span> You&apos;re contacted when it&apos;s ready to
                    collect.
                  </li>
                </ol>
              </div>
            </div>
          </aside>
        </div>
      </div>
    );
  }

  // Reusable Filter Controls
  const renderFilterSections = () => (
    <div className="text-[13px]">
      <div className="flex items-center justify-between border-b border-slate-200 pb-3">
        <h2 className="font-heading text-[13.5px] font-bold text-navy">Filters</h2>
        <button
          type="button"
          onClick={clearAllFilters}
          className="text-[11.5px] font-semibold text-brand-blue hover:text-navy"
        >
          Clear all
        </button>
      </div>

      <div className="border-t border-slate-200 py-4 first:border-t-0 first:pt-0">
        <h3 className="qtr-label mb-3 text-slate-500">Use case</h3>
        <div className="space-y-2">
          {USE_CASE_TAGS.map((tag) => (
            <label key={tag} className="flex cursor-pointer items-center gap-2.5 text-[13px] text-slate-700">
              <input
                type="checkbox"
                checked={selectedTags.includes(tag)}
                onChange={() => toggleArr(selectedTags, tag, setSelectedTags)}
                className="h-4 w-4 rounded border-slate-300 text-brand-blue accent-sky-500"
              />
              <span>{tag}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="border-t border-slate-200 py-4">
        <h3 className="qtr-label mb-3 text-slate-500">Availability</h3>
        <div className="space-y-2">
          {[
            { id: 'all', label: 'All systems' },
            { id: 'available', label: 'Available now' },
            { id: 'in_development', label: 'In development' }
          ].map((opt) => (
            <label key={opt.id} className="flex cursor-pointer items-center gap-2.5 text-[13px] text-slate-700">
              <input
                type="radio"
                name="availability"
                checked={availability === opt.id}
                onChange={() => setAvailability(opt.id as any)}
                className="h-4 w-4 accent-sky-500"
              />
              <span className={availability === opt.id ? 'font-semibold text-navy' : ''}>{opt.label}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="border-t border-slate-200 py-4">
        <h3 className="qtr-label mb-3 text-slate-500">Component Budget (AUD)</h3>
        <div className="flex items-center gap-2">
          <input
            type="number"
            inputMode="numeric"
            placeholder="Min"
            value={minPrice}
            onChange={(e) => setMinPrice(e.target.value)}
            className="h-9 w-full rounded border border-slate-300 px-2 text-[12.5px] focus:border-brand-blue focus:outline-none"
          />
          <span className="text-slate-400">–</span>
          <input
            type="number"
            inputMode="numeric"
            placeholder="Max"
            value={maxPrice}
            onChange={(e) => setMaxPrice(e.target.value)}
            className="h-9 w-full rounded border border-slate-300 px-2 text-[12.5px] focus:border-brand-blue focus:outline-none"
          />
        </div>
      </div>

      <div className="border-t border-slate-200 py-4">
        <h3 className="qtr-label mb-3 text-slate-500">Memory</h3>
        <div className="space-y-2">
          {RAM_FILTERS.map((ram) => (
            <label key={ram} className="flex cursor-pointer items-center gap-2.5 text-[13px] text-slate-700">
              <input
                type="checkbox"
                checked={selectedRams.includes(ram)}
                onChange={() => toggleArr(selectedRams, ram, setSelectedRams)}
                className="h-4 w-4 rounded border-slate-300 text-brand-blue accent-sky-500"
              />
              <span>{ram}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="border-t border-slate-200 py-4">
        <h3 className="qtr-label mb-3 text-slate-500">Storage</h3>
        <div className="space-y-2">
          {STORAGE_FILTERS.map((st) => (
            <label key={st} className="flex cursor-pointer items-center gap-2.5 text-[13px] text-slate-700">
              <input
                type="checkbox"
                checked={selectedStorages.includes(st)}
                onChange={() => toggleArr(selectedStorages, st, setSelectedStorages)}
                className="h-4 w-4 rounded border-slate-300 text-brand-blue accent-sky-500"
              />
              <span>{st}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="border-t border-slate-200 py-4">
        <h3 className="qtr-label mb-3 text-slate-500">Target resolution</h3>
        <div className="space-y-2">
          {RESOLUTION_FILTERS.map((res) => (
            <label key={res} className="flex cursor-pointer items-center gap-2.5 text-[13px] text-slate-700">
              <input
                type="checkbox"
                checked={selectedResolutions.includes(res)}
                onChange={() => toggleArr(selectedResolutions, res, setSelectedResolutions)}
                className="h-4 w-4 rounded border-slate-300 text-brand-blue accent-sky-500"
              />
              <span>{res}</span>
            </label>
          ))}
        </div>
      </div>
    </div>
  );

  // CATALOGUE LIST VIEW (/prebuilt-pcs)
  return (
    <div>
      <PeripheralsWarningModal
        isOpen={Boolean(pendingAddToCartPc)}
        onAcknowledge={confirmAndAddPcToCart}
        onCancel={() => setPendingAddToCartPc(null)}
      />

      <div className="border-b border-slate-200 bg-white">
        <div className="qtr-wrap py-10 sm:py-14">
          <nav
            aria-label="Breadcrumb"
            className="mb-5 flex flex-wrap items-center gap-1 text-[11.5px] text-slate-500"
          >
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('home');
              }}
              className="hover:text-brand-blue"
            >
              Home
            </a>
            <span className="flex items-center gap-1">
              <ChevronRight className="w-[11px] h-[11px] text-slate-400" />
              <span className="text-slate-700">Prebuilt PCs</span>
            </span>
          </nav>

          <div className="flex items-center gap-3">
            <span className="h-[2px] w-8 bg-brand-blue" />
            <span className="qtr-label text-brand-blue">Prebuilt systems</span>
          </div>

          <h1 className="mt-4 max-w-3xl text-[32px] font-extrabold leading-[1.1] text-navy sm:text-[42px]">
            Desktop PCs, specified part by part
          </h1>
          <p className="mt-4 max-w-2xl text-[14.5px] leading-relaxed text-slate-600">
            Browse {systemsList.length} verified prebuilt systems across Budget, Mid-range, High performance, and Specialist workloads.
            Each card shows both the <strong>Component Subtotal</strong> and the <strong>Fully Assembled Price (+A$250 Option 3 Max)</strong> — Minimum (A$100) and Medium (A$150) packages are also available at checkout. PC components sourced from Centre Com.
          </p>

          {/* Tier Tabs */}
          <div className="mt-6 flex flex-wrap gap-2">
            {TIER_TABS.map((tier) => (
              <button
                key={tier}
                type="button"
                onClick={() => setSelectedTier(tier)}
                className={`inline-flex items-center gap-1.5 rounded-md border px-3.5 py-2 text-[12.5px] font-semibold transition ${
                  selectedTier === tier
                    ? 'border-navy bg-navy text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>{tier}</span>
                <span className={`font-mono text-[11px] ${selectedTier === tier ? 'text-sky-300' : 'text-slate-400'}`}>
                  ({tierCounts[tier] || 0})
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="qtr-wrap py-10 sm:py-12">
        <div className="flex flex-col gap-8 lg:flex-row">
          <aside className="hidden w-[248px] shrink-0 lg:block">
            <div className="sticky top-[84px]">{renderFilterSections()}</div>
          </aside>

          <div className="lg:hidden">
            <button
              type="button"
              onClick={() => setMobileFiltersOpen(true)}
              className="inline-flex h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-[12.5px] font-semibold text-navy"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Filters
            </button>
          </div>

          {mobileFiltersOpen && (
            <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Filter systems">
              <div className="fixed inset-0 bg-navy/50" onClick={() => setMobileFiltersOpen(false)} />
              <div className="fixed inset-y-0 left-0 w-full max-w-xs bg-white p-5 overflow-y-auto shadow-2xl">
                <div className="mb-4 flex items-center justify-between">
                  <span className="font-heading text-[15px] font-bold text-navy">Filter systems</span>
                  <button
                    type="button"
                    onClick={() => setMobileFiltersOpen(false)}
                    className="p-1.5 text-slate-500 hover:text-navy"
                    aria-label="Close filters"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                {renderFilterSections()}
              </div>
            </div>
          )}

          <div className="min-w-0 flex-1">
            <div className="mb-6 flex flex-col gap-3 border-b border-slate-200 pb-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative flex-1 sm:max-w-[340px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-[15px] h-[15px] text-slate-400" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search systems, CPUs, GPUs or workloads"
                  aria-label="Search prebuilt PCs"
                  className="h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 text-[13px] text-navy placeholder:text-slate-400 focus:border-brand-blue focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-3">
                <span className="hidden text-[12px] text-slate-500 sm:inline">
                  {filteredSystems.length} system{filteredSystems.length === 1 ? '' : 's'}
                </span>
                <select
                  aria-label="Sort systems"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as any)}
                  className="h-10 w-[180px] rounded-md border border-slate-300 bg-white px-3 text-[12.5px] font-medium text-navy focus:border-brand-blue focus:outline-none"
                >
                  <option value="featured">Featured</option>
                  <option value="price_asc">Price: Low to High</option>
                  <option value="price_desc">Price: High to Low</option>
                </select>
              </div>
            </div>

            {filteredSystems.length === 0 ? (
              <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 px-6 py-12 text-center">
                <p className="font-heading text-[16px] font-bold text-navy">No matching systems</p>
                <p className="mt-1 text-[13px] text-slate-600">Try clearing one or more filters.</p>
                <button
                  type="button"
                  onClick={clearAllFilters}
                  className="mt-4 inline-flex h-10 items-center rounded-md border border-slate-300 bg-white px-4 text-[12.5px] font-semibold text-navy hover:bg-slate-50"
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
                {filteredSystems.map((pc) => {
                  const breakdown = getPrebuiltPricingBreakdown(pc.basePrice);
                  const statusBadge = getPricingStatusBadge(pc.pricingStatus);
                  return (
                    <div
                      key={pc.id}
                      className="group flex flex-col overflow-hidden rounded-md border border-slate-200 bg-white transition hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-lift"
                    >
                      <a
                        href={`/prebuilt-pcs/${pc.id}`}
                        onClick={(e) => {
                          e.preventDefault();
                          onNavigate('prebuilt-detail', { slug: pc.id });
                        }}
                        className="relative aspect-[4/3] overflow-hidden bg-white border-b border-slate-100 block"
                      >
                        {pc.image && (
                          <img
                            src={pc.image}
                            alt={pc.name}
                            loading="lazy"
                            className="h-full w-full object-contain p-3 transition duration-500 group-hover:scale-[1.03]"
                          />
                        )}
                        <span
                          className={`absolute left-3 top-3 inline-flex items-center gap-1.5 rounded border px-2 py-1 text-[10.5px] font-bold uppercase tracking-wide ${statusBadge.cls}`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${statusBadge.dot}`} />
                          {statusBadge.label}
                        </span>
                        {pc.categoryTier && (
                          <span className="absolute right-3 top-3 rounded border border-slate-200 bg-white/95 px-2 py-0.5 text-[10px] font-bold uppercase text-navy">
                            {pc.categoryTier}
                          </span>
                        )}
                      </a>

                      <div className="flex flex-1 flex-col p-5">
                        <p className="qtr-label text-slate-500">
                          {(pc.useCaseTags && pc.useCaseTags.slice(0, 2).join(' · ')) || 'Qwick Tech Repairs'}
                        </p>
                        <a
                          href={`/prebuilt-pcs/${pc.id}`}
                          onClick={(e) => {
                            e.preventDefault();
                            onNavigate('prebuilt-detail', { slug: pc.id });
                          }}
                        >
                          <h3 className="mt-1.5 font-heading text-[16.5px] font-bold leading-snug text-navy transition group-hover:text-brand-blue">
                            {pc.name}
                          </h3>
                        </a>
                        <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-relaxed text-slate-600">
                          {pc.tagline}
                        </p>
                        <div className="mt-3 flex flex-wrap gap-1.5">
                          <span className="rounded bg-slate-100 px-2 py-1 text-[10.5px] font-medium text-slate-600 truncate max-w-full">
                            {pc.specsSummary.cpu.split('—')[0].trim()}
                          </span>
                          <span className="rounded bg-slate-100 px-2 py-1 text-[10.5px] font-medium text-slate-600 truncate max-w-full">
                            {pc.specsSummary.gpu}
                          </span>
                        </div>

                        <div className="mt-auto pt-5 space-y-3">
                          <div className="rounded border border-slate-200 bg-slate-50 p-2.5 space-y-1">
                            <div className="flex items-baseline justify-between gap-2 text-[11.5px] text-slate-600">
                              <span>Component subtotal:</span>
                              <span className="font-bold text-navy">{formatAud(breakdown.partsSubtotal)}</span>
                            </div>
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="text-[11px] font-semibold text-brand-blue">
                                Assembled (Option 3 Max +$250):
                              </span>
                              <span className="font-heading text-[17px] font-extrabold leading-none text-navy">
                                {formatAud(breakdown.assembledMaxPrice)}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setPendingAddToCartPc(pc)}
                              className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-md bg-navy px-3 text-[12px] font-semibold text-white transition hover:bg-navy-800"
                            >
                              <ShoppingCart className="w-3.5 h-3.5" />
                              <span>Add to cart</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onNavigate('prebuilt-detail', { slug: pc.id })}
                              className="inline-flex h-9 items-center gap-1 rounded-md border border-slate-300 px-3 text-[12px] font-semibold text-navy hover:bg-slate-50"
                            >
                              Details <ArrowRight className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
