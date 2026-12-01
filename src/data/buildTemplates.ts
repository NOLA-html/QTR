import { BuilderPart, isPublishedVerifiedPart } from './builderCatalog.ts';

export interface BuildTemplateDefinition {
  id: string;
  name: string;
  tagline: string;
  targetUseCase: string;
  platform: 'AMD' | 'Intel';
  preferredPartIds: Partial<Record<BuilderPart['category'], string[]>>;
}

export const BUILD_TEMPLATES: BuildTemplateDefinition[] = [
  {
    id: 'budget-gaming',
    name: 'Budget Gaming',
    tagline: 'Value AM4 system for smooth 1080p esports & everyday titles.',
    targetUseCase: '1080p Budget Gaming',
    platform: 'AMD',
    preferredPartIds: {
      cpu: ['cpu-r5-5600', 'cpu-r5-5600x'],
      cooler: ['cooler-deepcool-ak400'],
      motherboard: ['mb-asus-b550m-a'],
      ram: ['ram-gskill-16-d4', 'ram-kingston-fury-16-d4'],
      gpu: ['gpu-xfx-rx7600', 'gpu-msi-5050-shadow'],
      storage: ['ssd-biwin-nv3500-1tb', 'ssd-lexar-nq780-1tb'],
      psu: ['psu-asus-750w'],
      case: ['case-okinos-aqua-uno', 'case-asus-ap201-black'],
      os: ['os-win11-home']
    }
  },
  {
    id: 'entry-gaming',
    name: 'Entry-Level Gaming',
    tagline: 'Modern RTX 5050 1080p build on AM4 with 32GB DDR4 headroom.',
    targetUseCase: '1080p High-FPS Gaming',
    platform: 'AMD',
    preferredPartIds: {
      cpu: ['cpu-r5-5600x', 'cpu-r7-5700x', 'cpu-r5-5600'],
      cooler: ['cooler-deepcool-ak400'],
      motherboard: ['mb-asus-b550m-a'],
      ram: ['ram-gskill-neo-32-d4', 'ram-kingston-fury-16-d4'],
      gpu: ['gpu-msi-5050-shadow', 'gpu-gigabyte-5060-eagle'],
      storage: ['ssd-lexar-nq780-1tb', 'ssd-pny-cs1031-1tb'],
      psu: ['psu-asus-750w'],
      case: ['case-okinos-aqua-uno', 'case-asus-ap201-black'],
      os: ['os-win11-home']
    }
  },
  {
    id: 'mid-range-gaming',
    name: 'Mid-Range Gaming',
    tagline: 'AM5 DDR5 platform pairing Ryzen 5 7600 with RTX 5060 Eagle.',
    targetUseCase: '1080p / 1440p Gaming',
    platform: 'AMD',
    preferredPartIds: {
      cpu: ['cpu-r5-7600', 'cpu-r5-7500f', 'cpu-r5-7600x'],
      cooler: ['cooler-deepcool-ak400', 'cooler-thermalright-pa120'],
      motherboard: ['mb-msi-b650m-gaming-plus', 'mb-asus-tuf-b650em-plus'],
      ram: ['ram-kingston-fury-rgb-32-d5', 'ram-kingston-fury-32-d5'],
      gpu: ['gpu-gigabyte-5060-eagle', 'gpu-pny-5060ti-8g', 'gpu-xfx-9070gre'],
      storage: ['ssd-lexar-nq780-1tb', 'ssd-kingston-nv3-1tb'],
      psu: ['psu-asus-750w'],
      case: ['case-asus-ap201-black', 'case-okinos-aqua-uno'],
      os: ['os-win11-home']
    }
  },
  {
    id: '1440p-gaming',
    name: '1440p Gaming',
    tagline: 'QHD high-refresh rig with Ryzen 5 7500X3D & Radeon RX 9070 GRE 12GB.',
    targetUseCase: '1440p High-Refresh Gaming',
    platform: 'AMD',
    preferredPartIds: {
      cpu: ['cpu-r5-7500x3d', 'cpu-r5-7600x', 'cpu-r5-7500f'],
      cooler: ['cooler-thermalright-pa120', 'cooler-deepcool-ak400'],
      motherboard: ['mb-asus-tuf-b650em-plus', 'mb-msi-b650m-gaming-plus'],
      ram: ['ram-kingston-fury-rgb-32-d5', 'ram-kingston-fury-32-d5'],
      gpu: ['gpu-xfx-9070gre', 'gpu-pny-5060ti-8g'],
      storage: ['ssd-kingston-nv3-1tb', 'ssd-lexar-nq780-1tb'],
      psu: ['psu-asus-750w', 'psu-corsair-1000w'],
      case: ['case-asus-ap201-black', 'case-corsair-4000d'],
      os: ['os-win11-home']
    }
  },
  {
    id: 'high-end-gaming',
    name: 'High-End Gaming',
    tagline: 'Ryzen 7 7800X3D & RTX 5070 Ti 16GB built for maximum frame rates.',
    targetUseCase: 'Ultra 1440p & 4K Gaming',
    platform: 'AMD',
    preferredPartIds: {
      cpu: ['cpu-r7-7800x3d', 'cpu-r7-7700'],
      cooler: ['cooler-thermalright-pa120'],
      motherboard: ['mb-asus-tuf-b650e-plus', 'mb-asus-x670e-strix'],
      ram: ['ram-kingston-fury-rgb-32-d5', 'ram-kingston-fury-32-d5'],
      gpu: ['gpu-pny-5070ti', 'gpu-gigabyte-9070xt-ice', 'gpu-gigabyte-5070-gaming'],
      storage: ['ssd-kingston-nv3-2tb', 'ssd-samsung-990pro-2tb'],
      psu: ['psu-corsair-1000w'],
      case: ['case-asus-a32-plus', 'case-corsair-4000d'],
      os: ['os-win11-home']
    }
  },
  {
    id: '4k-gaming',
    name: '4K Gaming',
    tagline: 'Flagship Ryzen 7 9800X3D + RTX 5080 16GB OC showcase rig.',
    targetUseCase: 'Native 4K Ultra Gaming',
    platform: 'AMD',
    preferredPartIds: {
      cpu: ['cpu-r7-9800x3d', 'cpu-r7-7800x3d'],
      cooler: ['cooler-thermalright-pa120'],
      motherboard: ['mb-asus-x670e-strix', 'mb-asus-tuf-b650e-plus'],
      ram: ['ram-kingston-fury-rgb-32-d5', 'ram-team-tcreate-64-d5'],
      gpu: ['gpu-asus-5080-prime', 'gpu-pny-5070ti'],
      storage: ['ssd-samsung-990pro-2tb', 'ssd-kingston-nv3-2tb'],
      psu: ['psu-corsair-1000w'],
      case: ['case-asus-a32-plus', 'case-corsair-4000d'],
      os: ['os-win11-home']
    }
  },
  {
    id: 'streaming-pc',
    name: 'Streaming PC',
    tagline: 'NVENC RTX 5070 12GB + Ryzen 7 7700 tuned for low-latency encoding.',
    targetUseCase: '1440p Gaming + Live Streaming',
    platform: 'AMD',
    preferredPartIds: {
      cpu: ['cpu-r7-7700', 'cpu-r7-7800x3d'],
      cooler: ['cooler-thermalright-pa120'],
      motherboard: ['mb-asus-tuf-b650e-plus', 'mb-msi-b650m-gaming-plus'],
      ram: ['ram-kingston-fury-rgb-32-d5', 'ram-kingston-fury-32-d5'],
      gpu: ['gpu-gigabyte-5070-gaming', 'gpu-pny-5060ti-8g'],
      storage: ['ssd-samsung-990pro-1tb', 'ssd-kingston-nv3-2tb'],
      psu: ['psu-corsair-1000w', 'psu-asus-750w'],
      case: ['case-corsair-4000d', 'case-asus-a32-plus'],
      os: ['os-win11-home']
    }
  },
  {
    id: 'content-creation',
    name: 'Content Creation PC',
    tagline: 'Intel Core Ultra 5 / i9 DDR5 workstation with 64GB RAM & RTX 5070.',
    targetUseCase: '4K Video Editing & Motion',
    platform: 'Intel',
    preferredPartIds: {
      cpu: ['cpu-core-ultra-5-245k', 'cpu-i9-14900k'],
      cooler: ['cooler-thermalright-pa120'],
      motherboard: ['mb-asus-tuf-z890-plus', 'mb-asus-b760-plus-d5'],
      ram: ['ram-team-tcreate-64-d5', 'ram-corsair-64-d5', 'ram-kingston-fury-32-d5'],
      gpu: ['gpu-gigabyte-5070-gaming', 'gpu-pny-5070ti'],
      storage: ['ssd-samsung-990pro-2tb', 'ssd-kingston-nv3-2tb'],
      psu: ['psu-corsair-1000w'],
      case: ['case-corsair-4000d', 'case-asus-a32-plus'],
      os: ['os-win11-pro', 'os-win11-home']
    }
  },
  {
    id: 'workstation',
    name: 'Workstation',
    tagline: '24-core Intel Core i9-14900K, 64GB DDR5 & Windows 11 Pro.',
    targetUseCase: '3D Rendering, CAD & Dev',
    platform: 'Intel',
    preferredPartIds: {
      cpu: ['cpu-i9-14900k', 'cpu-core-ultra-5-245k'],
      cooler: ['cooler-thermalright-pa120'],
      motherboard: ['mb-asus-b760-plus-d5', 'mb-asus-tuf-z890-plus'],
      ram: ['ram-team-tcreate-64-d5', 'ram-kingston-fury-64-d5'],
      gpu: ['gpu-pny-5070ti', 'gpu-asus-5080-prime'],
      storage: ['ssd-samsung-990pro-2tb', 'ssd-samsung-870evo-2tb'],
      psu: ['psu-corsair-1000w'],
      case: ['case-corsair-4000d', 'case-asus-a32-plus'],
      os: ['os-win11-pro']
    }
  },
  {
    id: 'office-pc',
    name: 'Office PC',
    tagline: 'Quiet, crisp Intel workstation with fast NVMe boot & Windows 11 Pro.',
    targetUseCase: 'Home Office & Business',
    platform: 'Intel',
    preferredPartIds: {
      cpu: ['cpu-i5-12400f', 'cpu-i5-14400f'],
      cooler: ['cooler-deepcool-ak400'],
      motherboard: ['mb-asus-b760-plus-d5'],
      ram: ['ram-kingston-fury-16-d5'],
      gpu: ['gpu-msi-5050-shadow', 'gpu-xfx-rx7600'],
      storage: ['ssd-crucial-p310-500gb', 'ssd-lexar-nq780-1tb'],
      psu: ['psu-asus-750w'],
      case: ['case-corsair-4000d', 'case-okinos-aqua-uno'],
      os: ['os-win11-pro', 'os-win11-home']
    }
  }
];

export interface ResolvedTemplateResult {
  platform: 'AMD' | 'Intel';
  selectedParts: Partial<Record<BuilderPart['category'], BuilderPart>>;
  resolvedCount: number;
  unavailableCategories: string[];
  lowStockCategories: string[];
}

export function resolveBuildTemplate(
  template: BuildTemplateDefinition,
  catalog: BuilderPart[]
): ResolvedTemplateResult {
  const verifiedPool = catalog.filter((p) => isPublishedVerifiedPart(p));
  const byId = new Map(verifiedPool.map((p) => [p.id, p]));
  const selectedParts: Partial<Record<BuilderPart['category'], BuilderPart>> = {};
  const unavailableCategories: string[] = [];
  const lowStockCategories: string[] = [];

  const isUnavailableStatus = (status?: string) => status === 'unavailable' || status === 'out_of_stock';

  for (const [cat, candidateIds] of Object.entries(template.preferredPartIds)) {
    if (!candidateIds || candidateIds.length === 0) continue;
    let picked: BuilderPart | undefined;
    for (const id of candidateIds) {
      const match = byId.get(id);
      if (match && !isUnavailableStatus(match.stockStatus)) {
        picked = match;
        break;
      }
    }
    if (!picked) {
      // Fallback: check if any candidate exists in pool even if unavailable
      for (const id of candidateIds) {
        const match = byId.get(id);
        if (match) {
          picked = match;
          break;
        }
      }
    }
    if (picked) {
      selectedParts[cat as BuilderPart['category']] = picked;
      if (isUnavailableStatus(picked.stockStatus)) {
        unavailableCategories.push(cat);
      } else if (picked.stockStatus === 'low_stock' || picked.stockStatus === 'special_order') {
        lowStockCategories.push(cat);
      }
    } else {
      unavailableCategories.push(cat);
    }
  }

  return {
    platform: template.platform,
    selectedParts,
    resolvedCount: Object.keys(selectedParts).length,
    unavailableCategories,
    lowStockCategories
  };
}
