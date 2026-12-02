import fs from 'node:fs';
import path from 'node:path';
import { BUILDER_PARTS, type BuilderPart } from '../src/data/builderCatalog.ts';
import {
  ASSEMBLY_MAX_FEE_AUD,
  THREE_CUSTOM_PCS,
  getPrebuiltPricingBreakdown,
  type CustomPcProduct,
  type PcComponentItem
} from '../src/utils/pricing.ts';
import { evaluateBuildCompatibility } from '../src/utils/compatibility.ts';
import { firebaseCentrecomService, type FirebaseProduct } from './firebaseCentrecomService.ts';
import { getReadableDataPath, getWritableDataPath, getWritableDataDir } from './storageDir.ts';
import {
  appendSecurityLog,
  readDatabase,
  writeDatabase,
  type CustomPrebuiltDraft,
  type PrebuiltReviewChecklist,
  type PrebuiltReviewRecord
} from './db.ts';
import {
  applyManualPrebuiltReviewDecision,
  createDefaultChecklist,
  isPrebuiltPubliclyVisible,
  resolvePrebuiltReviewRecord,
  summarizePrebuiltReviews,
  type PrebuiltReviewAction,
  type ReviewActorType
} from './prebuiltReviewLogic.ts';

export type PrebuiltPricingStatus =
  | 'Live verified'
  | 'Recently verified'
  | 'Last known'
  | 'Estimated'
  | 'Unavailable'
  | 'Needs manual review';

export interface PrebuiltSwapSuggestion {
  missingPartId?: string;
  missingPartName: string;
  category: string;
  reason: string;
  suggestedPartId: string;
  suggestedPartName: string;
  suggestedPriceAUD: number;
}

export interface PrebuiltPriceAlert {
  id: string;
  prebuiltId: string;
  prebuiltName: string;
  severity: 'info' | 'warning' | 'critical';
  message: string;
  previousTotalAUD: number;
  currentTotalAUD: number;
  deltaAUD: number;
  detectedAt: string;
}

export interface PrebuiltMonitorSnapshot {
  runId: string;
  checkedAt: string;
  triggerSource: 'daily_scheduler' | 'admin_manual' | 'pre_checkout' | 'startup';
  totalPrebuilts: number;
  liveVerifiedCount: number;
  needsReviewCount: number;
  unavailableCount: number;
  alertsCount: number;
  alerts: PrebuiltPriceAlert[];
  builds: Array<{
    prebuiltId: string;
    name: string;
    basePrice: number;
    assembledMaxPrice: number;
    pricingStatus: PrebuiltPricingStatus;
    swapCount: number;
  }>;
}

interface ResearchedPrebuiltBlueprint {
  id: string;
  name: string;
  tagline: string;
  shortDescription: string;
  tier: string;
  categoryTier: 'Budget' | 'Mid-range' | 'High performance' | 'Specialist';
  useCaseTags: string[];
  resolution: '1080p' | '1440p' | '1440p high refresh / 4K';
  accentColor: string;
  badge: string;
  description: string;
  aboutParagraphs: string[];
  targetAudience: string;
  researchSummary: string;
  partIds: {
    cpu: string;
    cooler: string;
    motherboard: string;
    gpu: string;
    ram: string;
    storage: string;
    case: string;
    psu: string;
    os: string;
  };
  features: string[];
}

const RESEARCHED_BLUEPRINTS: ResearchedPrebuiltBlueprint[] = [
  {
    id: 'value-entry-ryzen',
    name: 'QTR Essential 5600',
    tagline: 'Entry 1080p desktop & study PC with Radeon RX 7600 8GB and 1TB NVMe.',
    shortDescription: 'Dependable budget desktop for study, office multitasking, and crisp 1080p gaming.',
    tier: 'Budget Entry System',
    categoryTier: 'Budget',
    useCaseTags: ['Gaming', 'Home & Office', 'Productivity'],
    resolution: '1080p',
    accentColor: 'blue',
    badge: 'Budget',
    description:
      'Designed around Australian component availability for families, students, and everyday 1080p gamers: Ryzen 5 5600 6-core processing paired with 16GB DDR4 memory, 1TB Gen4 NVMe storage, and XFX RX 7600 graphics.',
    aboutParagraphs: [
      'A practical budget configuration avoiding unbranded power supplies or tiny storage drives. Built on Socket AM4 with dual-channel 16GB memory and an ASUS Prime 750W 80+ Bronze unit.',
      'Includes genuine Windows 11 Home OEM licensing in the component subtotal, backed by full workshop assembly options.'
    ],
    targetAudience: 'Home offices, university coursework, everyday multitasking, and smooth 1080p esports gaming.',
    researchSummary: 'AM4 entry value architecture balancing 6-core Zen 3 efficiency with 8GB RDNA3 1080p GPU power.',
    partIds: {
      cpu: 'cpu-r5-5600',
      cooler: 'cooler-deepcool-ak400',
      motherboard: 'mb-asus-b550m-a',
      gpu: 'gpu-xfx-rx7600',
      ram: 'ram-kingston-fury-16-d4',
      storage: 'ssd-lexar-nq780-1tb',
      case: 'case-okinos-aqua-uno',
      psu: 'psu-asus-750w',
      os: 'os-win11-home'
    },
    features: [
      'AMD Ryzen 5 5600 6C/12T cooled by DeepCool AK400 tower heatsink',
      'XFX Speedster SWFT 210 Radeon RX 7600 8GB for high-framerate 1080p gaming',
      '1TB Lexar Gen4 NVMe SSD & built-in ASUS B550M Wi-Fi networking',
      'Windows 11 Home OEM licence included in component subtotal'
    ]
  },
  {
    id: 'budget-esports-12400f',
    name: 'QTR Strike 12400F',
    tagline: 'Intel LGA1700 DDR5 budget gaming desktop with RTX 5050 DLSS graphics.',
    shortDescription: 'Accessible Intel DDR5 gaming build built for competitive 1080p frame rates.',
    tier: 'Budget Intel DDR5 Build',
    categoryTier: 'Budget',
    useCaseTags: ['Gaming', 'Streaming'],
    resolution: '1080p',
    accentColor: 'cyan',
    badge: 'Budget',
    description:
      'Pairs Intel’s Core i5-12400F on an ASUS TUF B760-PLUS WiFi DDR5 motherboard with an MSI GeForce RTX 5050 8GB Shadow 2X OC GPU and DDR5-6000 memory.',
    aboutParagraphs: [
      'Uses modern DDR5 on a full-size ATX TUF Gaming motherboard with clear headroom for future 14th Gen Intel processor upgrades.',
      'Windows 11 Home OEM is included inside the parts subtotal, with assembly tier selected at checkout.'
    ],
    targetAudience: 'First-time PC gamers, esports players, and casual streamers on 1080p high-refresh monitors.',
    researchSummary: 'LGA1700 DDR5 platform entry pairing RTX 5050 NVENC encoding with upgradeable TUF B760 VRM.',
    partIds: {
      cpu: 'cpu-i5-12400f',
      cooler: 'cooler-deepcool-ak400',
      motherboard: 'mb-asus-b760-plus-d5',
      gpu: 'gpu-msi-5050-shadow',
      ram: 'ram-kingston-fury-16-d5',
      storage: 'ssd-pny-cs1031-1tb',
      case: 'case-corsair-4000d',
      psu: 'psu-asus-750w',
      os: 'os-win11-home'
    },
    features: [
      'Intel Core i5-12400F on ASUS TUF B760-PLUS WiFi DDR5 ATX platform',
      'MSI GeForce RTX 5050 8GB OC with modern AV1/NVENC streaming encoder',
      'High-airflow Corsair 4000D Airflow chassis with generous internal space',
      '1TB NVMe SSD and Windows 11 Home OEM included'
    ]
  },
  {
    id: 'specialist-home-office',
    name: 'QTR Studio Lite Office',
    tagline: 'Compact quiet AM5 Micro-ATX workstation tuned for office, study, and multi-display productivity.',
    shortDescription: 'Clean mesh Micro-ATX workstation for business workflows, spreadsheets, and light design.',
    tier: 'Specialist Home & Office',
    categoryTier: 'Specialist',
    useCaseTags: ['Home & Office', 'Productivity'],
    resolution: '1080p',
    accentColor: 'slate',
    badge: 'Home & Office',
    description:
      'Built inside the minimalist ASUS Prime AP201 Micro-ATX mesh chassis for quiet desk placement, featuring an AMD Ryzen 5 7600X, MSI B650M Gaming Plus WiFi, 16GB DDR5, and RTX 5060 graphics.',
    aboutParagraphs: [
      'Pre-loaded with Windows 11 Pro OEM for BitLocker encryption and business networking tools alongside a responsive PCIe Gen4 NVMe boot drive.',
      'Compact enough to tuck cleanly onto any studio desk while supporting up to three simultaneous monitors.'
    ],
    targetAudience: 'Remote professionals, accountants, students, and home-office setups needing quiet reliability.',
    researchSummary: 'Compact ASUS AP201 mesh footprint with Ryzen 5 7600X single-core speed and Windows 11 Pro.',
    partIds: {
      cpu: 'cpu-r5-7600x',
      cooler: 'cooler-deepcool-ak400',
      motherboard: 'mb-msi-b650m-gaming-plus',
      gpu: 'gpu-gigabyte-5060-eagle',
      ram: 'ram-kingston-fury-16-d5',
      storage: 'ssd-crucial-p310-500gb',
      case: 'case-asus-ap201-black',
      psu: 'psu-asus-750w',
      os: 'os-win11-pro'
    },
    features: [
      'Compact ASUS Prime AP201 Micro-ATX mesh chassis with understated professional look',
      'AMD Ryzen 5 7600X + MSI B650M Gaming Plus WiFi with fast 2.5G LAN',
      'Gigabyte RTX 5060 8GB driving crisp multi-monitor 4K desktop displays',
      'Includes genuine Microsoft Windows 11 Pro OEM licence'
    ]
  },
  {
    id: 'midrange-am5-gamer',
    name: 'QTR Apex AM5 5060',
    tagline: 'Balanced 32GB DDR5 AM5 gaming rig with RTX 5060 OC and 1TB Gen4 NVMe.',
    shortDescription: 'Well-rounded mid-range AM5 system built with 32GB DDR5 and modern NVIDIA features.',
    tier: 'Mid-Range All-Rounder',
    categoryTier: 'Mid-range',
    useCaseTags: ['Gaming', 'Content creation', 'Productivity'],
    resolution: '1440p',
    accentColor: 'blue',
    badge: 'Mid-range',
    description:
      'Step onto AM5 with zero bottlenecks: Ryzen 5 7600X cooled by DeepCool AK400, ASUS TUF Gaming B650EM-PLUS WIFI, 32GB Kingston Fury Beast DDR5-6000, and Gigabyte RTX 5060 Eagle OC inside the Corsair 4000D Airflow.',
    aboutParagraphs: [
      '32GB DDR5 dual-channel RAM ensures smooth modern AAA games alongside background Discord, browser tabs, and OBS recording.',
      'Long-term AM5 upgrade path makes future CPU swaps effortless.'
    ],
    targetAudience: 'Everyday 1080p/1440p gamers, hobbyist editors, and multi-monitor users wanting 32GB DDR5.',
    researchSummary: 'Balanced 32GB DDR5-6000 + Ryzen 5 7600X AM5 architecture inside Corsair 4000D Airflow.',
    partIds: {
      cpu: 'cpu-r5-7600x',
      cooler: 'cooler-deepcool-ak400',
      motherboard: 'mb-asus-tuf-b650em-plus',
      gpu: 'gpu-gigabyte-5060-eagle',
      ram: 'ram-kingston-fury-32-d5',
      storage: 'ssd-kingston-nv3-1tb',
      case: 'case-corsair-4000d',
      psu: 'psu-asus-750w',
      os: 'os-win11-home'
    },
    features: [
      '32GB (2x16GB) Kingston Fury Beast DDR5-6000 dual-channel memory',
      'ASUS TUF Gaming B650EM-PLUS WIFI AM5 Micro-ATX motherboard',
      'Kingston NV3 1TB PCIe Gen4 NVMe SSD & Gigabyte RTX 5060 Eagle OC 8GB',
      'Windows 11 Home OEM included in component pricing'
    ]
  },
  {
    id: 'midrange-intel-14400f',
    name: 'QTR Horizon 14400F',
    tagline: '10-core Intel Core i5-14400F, 32GB DDR5, and RTX 5060 Ti OC for gaming and builds.',
    shortDescription: 'Versatile 10-core/16-thread Intel DDR5 desktop for gaming, code compilation, and multitasking.',
    tier: 'Mid-Range Intel Performer',
    categoryTier: 'Mid-range',
    useCaseTags: ['Gaming', 'Productivity', 'Programming / Dev'],
    resolution: '1440p',
    accentColor: 'indigo',
    badge: 'Mid-range',
    description:
      'Combines Intel’s 10-core i5-14400F hybrid P/E-core CPU with PNY’s RTX 5060 Ti 8GB OC, 32GB DDR5-6000, and a Samsung 990 PRO 1TB PCIe Gen4 SSD.',
    aboutParagraphs: [
      'Twin-tower Thermalright Peerless Assassin 120 SE cooling keeps sustained multi-core compiles and gaming boost clocks steady and quiet.',
      'Pairs fast hybrid responsiveness with genuine Samsung 990 PRO Gen4 storage speeds.'
    ],
    targetAudience: 'Programmers, university engineering students, and 1440p gamers running demanding background tools.',
    researchSummary: '10C/16T Intel i5-14400F paired with Samsung 990 PRO NVMe and twin-tower PA120 SE cooling.',
    partIds: {
      cpu: 'cpu-i5-14400f',
      cooler: 'cooler-thermalright-pa120',
      motherboard: 'mb-asus-b760-plus-d5',
      gpu: 'gpu-pny-5060ti-8g',
      ram: 'ram-kingston-fury-32-d5',
      storage: 'ssd-samsung-990pro-1tb',
      case: 'case-corsair-4000d',
      psu: 'psu-asus-750w',
      os: 'os-win11-home'
    },
    features: [
      'Intel Core i5-14400F 10C/16T + Thermalright Peerless Assassin 120 SE ARGB',
      'PNY GeForce RTX 5060 Ti 8GB OC GDDR7 graphics card',
      'Flagship Samsung 990 PRO 1TB PCIe Gen4 NVMe M.2 SSD',
      '32GB DDR5-6000 & Windows 11 Home OEM included'
    ]
  },
  {
    id: 'specialist-streamer-pro',
    name: 'QTR Broadcast 5070',
    tagline: 'Dedicated Twitch/YouTube streaming rig: 8-core Ryzen 7 7700, 12GB RTX 5070, 2TB NVMe.',
    shortDescription: 'Engineered for high-bitrate OBS streaming, gaming, and simultaneous capture.',
    tier: 'Specialist Streaming Rig',
    categoryTier: 'Specialist',
    useCaseTags: ['Streaming', 'Gaming', 'Content creation'],
    resolution: '1440p',
    accentColor: 'purple',
    badge: 'Streaming',
    description:
      'Powered by AMD’s 8-core/16-thread Ryzen 7 7700 alongside a 12GB Gigabyte RTX 5070 Gaming OC GPU, 32GB Kingston Fury Beast RGB DDR5, and 2TB Kingston NV3 storage.',
    aboutParagraphs: [
      'Eight full Zen 4 cores handle capture cards, Discord bots, VTuber tracking, and stream overlays smoothly while NVIDIA NVENC encodes crisp 1440p60/1080p60 broadcasts.',
      'Dual-tower Thermalright ARGB cooler and Corsair 4000D Airflow keep microphones happy with low acoustic noise.'
    ],
    targetAudience: 'Live streamers, VTubers, shoutcasters, and gameplay creators recording locally while live.',
    researchSummary: '8-core Ryzen 7 7700 + RTX 5070 12GB dual-hardware AV1/NVENC setup with 2TB Gen4 storage.',
    partIds: {
      cpu: 'cpu-r7-7700',
      cooler: 'cooler-thermalright-pa120',
      motherboard: 'mb-asus-tuf-b650e-plus',
      gpu: 'gpu-gigabyte-5070-gaming',
      ram: 'ram-kingston-fury-rgb-32-d5',
      storage: 'ssd-kingston-nv3-2tb',
      case: 'case-corsair-4000d',
      psu: 'psu-asus-750w',
      os: 'os-win11-home'
    },
    features: [
      'AMD Ryzen 7 7700 8C/16T + Gigabyte RTX 5070 Gaming OC 12GB',
      '32GB Kingston Fury Beast DDR5-6000 RGB + 2TB Kingston NV3 NVMe',
      'ASUS TUF Gaming B650E-PLUS WIFI ATX board with rich rear USB I/O for mics & cameras',
      'Windows 11 Home OEM included'
    ]
  },
  {
    id: 'specialist-dev-workstation',
    name: 'QTR Forge Dev 64',
    tagline: '64GB DDR5 programming, Docker & virtualisation workstation with Ryzen 7 7800X3D.',
    shortDescription: 'Quiet 64GB memory workstation built for local LLMs, containers, IDEs, and 1440p gaming.',
    tier: 'Specialist Developer Workstation',
    categoryTier: 'Specialist',
    useCaseTags: ['Programming / Dev', 'Productivity', 'Gaming'],
    resolution: '1440p',
    accentColor: 'emerald',
    badge: 'Programming / Dev',
    description:
      'Equipped with 64GB Team Group T-Create Expert DDR5-6000, Samsung 990 PRO 2TB Gen4 NVMe, Ryzen 7 7800X3D, and an RTX 5070 12GB GPU inside the understated ASUS Prime AP201 Micro-ATX chassis.',
    aboutParagraphs: [
      '64GB of high-speed T-Create DDR5 easily hosts multiple WSL2/Docker stacks, Android emulators, and database containers without memory swapping.',
      'Ships with Windows 11 Pro OEM for Hyper-V virtualisation and corporate domain compatibility.'
    ],
    targetAudience: 'Software engineers, DevOps specialists, data analysts, and engineers running VMs and Docker.',
    researchSummary: '64GB T-Create DDR5 + Samsung 990 PRO 2TB + Windows 11 Pro inside compact ASUS AP201 chassis.',
    partIds: {
      cpu: 'cpu-r7-7800x3d',
      cooler: 'cooler-thermalright-pa120',
      motherboard: 'mb-asus-b850m-e',
      gpu: 'gpu-gigabyte-5070-gaming',
      ram: 'ram-team-tcreate-64-d5',
      storage: 'ssd-samsung-990pro-2tb',
      case: 'case-asus-ap201-black',
      psu: 'psu-asus-750w',
      os: 'os-win11-pro'
    },
    features: [
      '64GB (2x32GB) Team Group T-Create Expert DDR5-6000 memory',
      'Samsung 990 PRO 2TB PCIe Gen4 NVMe SSD for near-instant build caches',
      'Gigabyte RTX 5070 12GB VRAM for CUDA/ML prototyping & dual 4K screens',
      'Includes Microsoft Windows 11 Pro OEM (Hyper-V & BitLocker ready)'
    ]
  },
  {
    id: 'specialist-video-editing',
    name: 'QTR Premiere Edit 5080',
    tagline: '4K/8K editing & DaVinci Resolve workstation: Intel Core Ultra 5 245K, 64GB DDR5, RTX 5080.',
    shortDescription: 'Hardware QuickSync + CUDA 16GB RTX 5080 workstation built for rapid 4K timeline scrubbing.',
    tier: 'Specialist Video Editing Rig',
    categoryTier: 'Specialist',
    useCaseTags: ['Video editing', 'Content creation', 'Productivity'],
    resolution: '1440p high refresh / 4K',
    accentColor: 'amber',
    badge: 'Video editing',
    description:
      'Marries Intel Quick Sync Media Engines on Core Ultra 5 245K (LGA1851) with ASUS PRIME RTX 5080 16GB GDDR7, 64GB Corsair Vengeance RGB DDR5, and 2TB Samsung 990 PRO Gen4 storage.',
    aboutParagraphs: [
      'Built on ASUS TUF GAMING Z890-PLUS WIFI with Corsair RM1000x 1000W Gold ATX 3.1 power headroom inside the panoramic ASUS A32 PLUS case.',
      'Windows 11 Pro OEM included for studio asset security and high-throughput external Thunderbolt/USB workflows.'
    ],
    targetAudience: 'Video editors, colourists, motion graphics artists, and 3D content creators in Premiere Pro, After Effects, and DaVinci Resolve.',
    researchSummary: 'LGA1851 Intel QuickSync + ASUS RTX 5080 16GB + 64GB DDR5 + RM1000x ATX 3.1 timeline accelerator.',
    partIds: {
      cpu: 'cpu-core-ultra-5-245k',
      cooler: 'cooler-thermalright-pa120',
      motherboard: 'mb-asus-tuf-z890-plus',
      gpu: 'gpu-asus-5080-prime',
      ram: 'ram-corsair-64-d5',
      storage: 'ssd-samsung-990pro-2tb',
      case: 'case-asus-a32-plus',
      psu: 'psu-corsair-1000w',
      os: 'os-win11-pro'
    },
    features: [
      'Intel Core Ultra 5 245K + ASUS TUF Z890-PLUS WIFI LGA1851 platform',
      'ASUS PRIME GeForce RTX 5080 16GB OC Edition GDDR7 for 4K/8K Resolve & Premiere exports',
      '64GB Corsair Vengeance RGB DDR5-6000 + 2TB Samsung 990 PRO Gen4 NVMe',
      'Corsair RM1000x 1000W 80+ Gold ATX 3.1 PSU + Windows 11 Pro OEM'
    ]
  },
  {
    id: 'high-perf-9070xt',
    name: 'QTR Titan 7800X3D Ice',
    tagline: '7800X3D 3D V-Cache + 16GB Radeon RX 9070 XT Gaming OC Ice + 2TB Samsung 990 PRO.',
    shortDescription: 'High-refresh 1440p & 4K powerhouse combining X3D cache with 16GB RX 9070 XT.',
    tier: 'High-Performance Gaming',
    categoryTier: 'High performance',
    useCaseTags: ['Gaming', 'Content creation', 'Streaming'],
    resolution: '1440p high refresh / 4K',
    accentColor: 'cyan',
    badge: 'High performance',
    description:
      'Pairs the renowned Ryzen 7 7800X3D on ASUS TUF GAMING B650E-PLUS WIFI ATX with Gigabyte’s Radeon RX 9070 XT Gaming OC Ice 16GB, 32GB Kingston Fury Beast DDR5-6000, and Corsair RM1000x 1000W power.',
    aboutParagraphs: [
      'Delivers locked high-refresh 1440p gameplay and strong 4K performance backed by 16GB GDDR6 frame buffer and Samsung 990 PRO 2TB storage.',
      'Includes genuine Windows 11 Home OEM and full 1000W Gold PSU headroom for future upgrades.'
    ],
    targetAudience: 'High-refresh 1440p/Ultrawide and 4K enthusiasts seeking top AMD gaming value.',
    researchSummary: 'AM5 X3D + 16GB RX 9070 XT + 2TB 990 PRO + RM1000x Gold headroom.',
    partIds: {
      cpu: 'cpu-r7-7800x3d',
      cooler: 'cooler-thermalright-pa120',
      motherboard: 'mb-asus-tuf-b650e-plus',
      gpu: 'gpu-gigabyte-9070xt-ice',
      ram: 'ram-kingston-fury-32-d5',
      storage: 'ssd-samsung-990pro-2tb',
      case: 'case-asus-a32-plus',
      psu: 'psu-corsair-1000w',
      os: 'os-win11-home'
    },
    features: [
      'AMD Ryzen 7 7800X3D (96MB 3D V-Cache) + ASUS TUF B650E-PLUS WIFI',
      'Gigabyte Radeon RX 9070 XT Gaming OC ICE 16GB GDDR6',
      'Samsung 990 PRO 2TB PCIe Gen4 NVMe + 32GB DDR5-6000',
      'Corsair RM1000x 1000W 80+ Gold PSU & Windows 11 Home OEM'
    ]
  },
  {
    id: 'high-perf-intel-creator',
    name: 'QTR Sovereign i9 5080',
    tagline: '24-core Core i9-14900K flagship paired with RTX 5080 16GB and 64GB DDR5.',
    shortDescription: 'Unthrottled 24-core Intel workstation and 4K gaming rig with 1000W Gold ATX 3.1 PSU.',
    tier: 'Flagship Creator & 4K System',
    categoryTier: 'High performance',
    useCaseTags: ['Gaming', 'Video editing', 'Content creation', 'Programming / Dev'],
    resolution: '1440p high refresh / 4K',
    accentColor: 'rose',
    badge: 'High performance',
    description:
      'Engineered with Intel’s 24-core/32-thread Core i9-14900K, ASUS PRIME RTX 5080 16GB OC Edition, 64GB Kingston FURY Beast DDR5-6000, and 2TB Samsung 990 PRO NVMe.',
    aboutParagraphs: [
      'Feeds intensive Unreal Engine shaders, 3D renders, simulation compiles, and 4K ray-traced titles via Corsair’s RM1000x 1000W 80+ Gold modular supply.',
      'Pre-loaded with Windows 11 Pro OEM for full creator and studio workstation capability.'
    ],
    targetAudience: 'Power users, Unreal/Blender artists, engineers, and 4K gamers demanding flagship multi-core + GPU speed.',
    researchSummary: '24-core i9-14900K + RTX 5080 16GB + 64GB Fury DDR5 + 1000W Gold PSU.',
    partIds: {
      cpu: 'cpu-i9-14900k',
      cooler: 'cooler-thermalright-pa120',
      motherboard: 'mb-asus-b760-plus-d5',
      gpu: 'gpu-asus-5080-prime',
      ram: 'ram-kingston-fury-64-d5',
      storage: 'ssd-samsung-990pro-2tb',
      case: 'case-asus-a32-plus',
      psu: 'psu-corsair-1000w',
      os: 'os-win11-pro'
    },
    features: [
      'Intel Core i9-14900K (24 cores / 32 threads) + Thermalright PA120 SE dual-tower cooler',
      'ASUS PRIME RTX 5080 16GB OC Edition + 64GB Kingston FURY Beast DDR5-6000',
      '2TB Samsung 990 PRO Gen4 NVMe + Corsair RM1000x 1000W 80+ Gold PSU',
      'Genuine Windows 11 Pro OEM licence included'
    ]
  }
];

const PART_MAP = new Map<string, BuilderPart>(BUILDER_PARTS.map((p) => [p.id, p]));

export function computePrebuiltFilterTags(pc: Partial<CustomPcProduct>): string[] {
  const tags = new Set<string>();
  if (pc.categoryTier) tags.add(pc.categoryTier);
  if (Array.isArray(pc.useCaseTags)) {
    for (const u of pc.useCaseTags) {
      if (u && u.trim()) tags.add(u.trim());
    }
  }
  const cpuStr = (pc.specsSummary?.cpu || '').toLowerCase();
  if (cpuStr.includes('ryzen') || cpuStr.includes('amd')) tags.add('AMD');
  if (cpuStr.includes('intel') || cpuStr.includes('core ')) tags.add('Intel');
  if (pc.resolution) tags.add(pc.resolution);
  return Array.from(tags);
}

function classifySignaturePcMetadata(pc: CustomPcProduct): Pick<
  CustomPcProduct,
  'categoryTier' | 'useCaseTags' | 'researchSummary'
> {
  if (pc.id === 'project-eclipse') {
    return {
      categoryTier: 'Budget',
      useCaseTags: ['Gaming', 'Home & Office'],
      researchSummary: 'AM4 entry value gaming build with RTX 5050 8GB and Windows 11 Home included.'
    };
  }
  if (pc.id === 'nitroforge-x3060') {
    return {
      categoryTier: 'Mid-range',
      useCaseTags: ['Gaming', 'Streaming', 'Content creation'],
      researchSummary: 'AM5 3D V-Cache Ryzen 5 7500X3D paired with 12GB RTX 3060 VRAM for 1440p.'
    };
  }
  return {
    categoryTier: 'High performance',
    useCaseTags: ['Gaming', 'Streaming', 'Content creation'],
    researchSummary: 'Zen 5 Ryzen 7 9800X3D paired with 16GB RX 9070 XT inside dual-chamber showcase chassis.'
  };
}

function evaluatePartAvailabilityStatus(
  partId: string | undefined,
  liveProducts: Map<string, FirebaseProduct>
): { status: PrebuiltPricingStatus; livePrice?: number; product?: FirebaseProduct } {
  if (!partId) return { status: 'Estimated' };
  const prod = liveProducts.get(partId);
  if (!prod) return { status: 'Estimated' };

  const livePrice = typeof prod.priceAUD === 'number' && prod.priceAUD > 0 ? prod.priceAUD : undefined;
  if (prod.status === 'unavailable' || prod.stockStatus === 'unavailable') {
    return { status: 'Unavailable', livePrice, product: prod };
  }
  if (!prod.published || prod.status === 'needs_review' || prod.status === 'price_check_failed') {
    return { status: 'Needs manual review', livePrice, product: prod };
  }

  const refTimestamp = prod.lastSuccessfulCheckAt || prod.lastCheckedAt || prod.updatedAt;
  if (refTimestamp) {
    const ageHours = (Date.now() - new Date(refTimestamp).getTime()) / (1000 * 60 * 60);
    if (ageHours <= 24) return { status: 'Live verified', livePrice, product: prod };
    if (ageHours <= 72) return { status: 'Recently verified', livePrice, product: prod };
    return { status: 'Last known', livePrice, product: prod };
  }
  return { status: 'Recently verified', livePrice, product: prod };
}

function findCompatibleSwap(
  missingPart: BuilderPart | undefined,
  category: string,
  liveProducts: Map<string, FirebaseProduct>
): PrebuiltSwapSuggestion | null {
  const normalizedCat = category.toLowerCase().includes('ssd') ? 'storage' : category.toLowerCase();
  const candidates = BUILDER_PARTS.filter((p) => {
    if (p.category !== normalizedCat) return false;
    const live = liveProducts.get(p.id);
    if (!live || !live.published || live.status === 'unavailable') return false;
    if (missingPart?.socket && p.socket && p.socket !== missingPart.socket) return false;
    if (missingPart?.ramType && p.ramType && p.ramType !== missingPart.ramType) return false;
    if (missingPart?.id === p.id) return false;
    return true;
  }).sort((a, b) => Math.abs(a.price - (missingPart?.price || 0)) - Math.abs(b.price - (missingPart?.price || 0)));

  const best = candidates[0];
  if (!best) return null;
  const bestPrice = liveProducts.get(best.id)?.priceAUD ?? best.price;
  return {
    missingPartId: missingPart?.id,
    missingPartName: missingPart?.name || category,
    category: normalizedCat,
    reason: 'Original catalogue item flagged unavailable or pending review; compatible published alternative identified.',
    suggestedPartId: best.id,
    suggestedPartName: best.name,
    suggestedPriceAUD: Number(bestPrice || 0)
  };
}

function buildFromBlueprint(
  bp: ResearchedPrebuiltBlueprint,
  liveProducts: Map<string, FirebaseProduct>
): CustomPcProduct {
  const orderedSlots: Array<{ slot: keyof ResearchedPrebuiltBlueprint['partIds']; label: string }> = [
    { slot: 'cpu', label: 'CPU' },
    { slot: 'cooler', label: 'CPU Cooler' },
    { slot: 'motherboard', label: 'Motherboard' },
    { slot: 'gpu', label: 'GPU' },
    { slot: 'ram', label: 'RAM' },
    { slot: 'storage', label: 'SSD' },
    { slot: 'case', label: 'Case' },
    { slot: 'psu', label: 'PSU' },
    { slot: 'os', label: 'Operating System' }
  ];

  const selectedForCompat: Record<string, BuilderPart> = {};
  const components: PcComponentItem[] = [];
  const statuses: PrebuiltPricingStatus[] = [];
  const swaps: PrebuiltSwapSuggestion[] = [];
  let partsTotal = 0;

  for (const { slot, label } of orderedSlots) {
    const partId = bp.partIds[slot];
    const staticPart = PART_MAP.get(partId);
    const liveCheck = evaluatePartAvailabilityStatus(partId, liveProducts);
    statuses.push(liveCheck.status);

    if (staticPart) {
      selectedForCompat[slot === 'storage' ? 'storage' : slot] = staticPart;
    }

    const priceAUD = liveCheck.livePrice ?? staticPart?.price ?? 0;
    partsTotal += priceAUD;

    components.push({
      partId,
      name: liveCheck.product?.model || staticPart?.name || partId,
      category: label,
      price: priceAUD,
      specNote: `${staticPart?.brand || liveCheck.product?.manufacturer || 'Verified'} — sourced from Centre Com.`
    });

    if (liveCheck.status === 'Unavailable' || liveCheck.status === 'Needs manual review') {
      const swap = findCompatibleSwap(staticPart, label, liveProducts);
      if (swap) swaps.push(swap);
    }
  }

  // Verify build compatibility deterministically
  const compatReport = evaluateBuildCompatibility(selectedForCompat, BUILDER_PARTS);
  if (compatReport.status === 'RED') {
    console.warn(`Prebuilt compatibility warning on ${bp.id}:`, compatReport.summary);
  }

  const priorityOrder: PrebuiltPricingStatus[] = [
    'Unavailable',
    'Needs manual review',
    'Estimated',
    'Last known',
    'Recently verified',
    'Live verified'
  ];
  let aggregateStatus: PrebuiltPricingStatus = 'Live verified';
  for (const candidate of priorityOrder) {
    if (statuses.includes(candidate)) {
      aggregateStatus = candidate;
      break;
    }
  }

  const casePart = PART_MAP.get(bp.partIds.case);
  const pricing = getPrebuiltPricingBreakdown(partsTotal);

  const pc: CustomPcProduct = {
    id: bp.id,
    name: bp.name,
    tagline: bp.tagline,
    shortDescription: bp.shortDescription,
    tier: bp.tier,
    categoryTier: bp.categoryTier,
    useCaseTags: bp.useCaseTags,
    resolution: bp.resolution,
    availability: aggregateStatus === 'Unavailable' ? 'in_development' : 'available',
    basePrice: pricing.partsSubtotal,
    assembledMaxPrice: pricing.assembledMaxPrice,
    assembledStartingPrice: pricing.assembledStartingPrice,
    image: casePart?.image || '/images/centrecom/case-corsair-4000d.jpg',
    accentColor: bp.accentColor,
    badge: bp.badge,
    description: bp.description,
    aboutParagraphs: bp.aboutParagraphs,
    targetAudience: bp.targetAudience,
    researchSummary: bp.researchSummary,
    pricingStatus: aggregateStatus,
    lastPriceVerifiedAt: new Date().toISOString(),
    swapSuggestions: swaps,
    components,
    compatibilitySummary: {
      status: compatReport.status,
      statusLabel: compatReport.statusLabel,
      summary: compatReport.summary,
      estimatedWattage: compatReport.estimatedWattage,
      recommendedPsuWattage: compatReport.recommendedPsuWattage,
      issues: compatReport.checks.map((c) => ({
        category: c.category,
        status: c.status,
        detail: c.detail
      }))
    },
    specsSummary: {
      cpu: PART_MAP.get(bp.partIds.cpu)?.name || '',
      gpu: PART_MAP.get(bp.partIds.gpu)?.name || '',
      ram: PART_MAP.get(bp.partIds.ram)?.name || '',
      motherboard: PART_MAP.get(bp.partIds.motherboard)?.name || '',
      storage: PART_MAP.get(bp.partIds.storage)?.name || '',
      cooler: PART_MAP.get(bp.partIds.cooler)?.name || '',
      case: casePart?.name || '',
      psu: PART_MAP.get(bp.partIds.psu)?.name || '',
      os: PART_MAP.get(bp.partIds.os)?.name || ''
    },
    features: [
      ...bp.features,
      `Compatibility checked (${compatReport.statusLabel} • ~${compatReport.estimatedWattage}W peak load)`
    ]
  };
  pc.filterTags = computePrebuiltFilterTags(pc);
  return pc;
}

class PrebuiltCatalogService {
  private history: PrebuiltMonitorSnapshot[] = [];
  private scheduler: NodeJS.Timeout | null = null;
  private lastKnownTotals = new Map<string, number>();

  constructor() {
    this.loadHistory();
    this.startDailyMonitor();
  }

  private loadHistory() {
    try {
      const historyFile = getReadableDataPath('prebuilt_price_history.json');
      if (fs.existsSync(historyFile)) {
        const parsed = JSON.parse(fs.readFileSync(historyFile, 'utf-8'));
        if (Array.isArray(parsed)) {
          this.history = parsed.slice(0, 90);
          const latest = this.history[0];
          if (latest && Array.isArray(latest.builds)) {
            for (const b of latest.builds) {
              this.lastKnownTotals.set(b.prebuiltId, b.basePrice);
            }
          }
        }
      }
    } catch {
      this.history = [];
    }
  }

  private saveHistory() {
    try {
      const writableDir = getWritableDataDir();
      if (!fs.existsSync(writableDir)) {
        fs.mkdirSync(writableDir, { recursive: true });
      }
      const historyFile = getWritableDataPath('prebuilt_price_history.json');
      fs.writeFileSync(historyFile, JSON.stringify(this.history.slice(0, 90), null, 2), 'utf-8');
    } catch (err) {
      console.warn('Prebuilt history save warning:', err);
    }
  }

  private startDailyMonitor() {
    // 24-hour background monitor (.unref so unit test processes terminate cleanly)
    this.scheduler = setInterval(() => {
      this.runDailyMonitor({ triggerSource: 'daily_scheduler' }).catch((e) =>
        console.warn('Scheduled prebuilt monitor warning:', e)
      );
    }, 24 * 60 * 60 * 1000);
    if (this.scheduler.unref) {
      this.scheduler.unref();
    }
  }

  public async getAllPrebuilts(): Promise<CustomPcProduct[]> {
    const allProducts = await firebaseCentrecomService.getAllProducts();
    const liveMap = new Map<string, FirebaseProduct>(allProducts.map((p) => [p.productId, p]));
    const dbState = readDatabase();
    const storedReviews = dbState.prebuiltReviews || {};

    const attachReviewState = (pc: CustomPcProduct): CustomPcProduct => {
      const reviewRecord = resolvePrebuiltReviewRecord(pc, storedReviews[pc.id]);
      return {
        ...pc,
        reviewStatus: reviewRecord.reviewStatus,
        published: reviewRecord.published,
        reviewedBy: reviewRecord.reviewedBy,
        reviewedAt: reviewRecord.reviewedAt,
        reviewNotes: reviewRecord.reviewNotes,
        reviewSource: reviewRecord.reviewSource,
        reviewChecklist: reviewRecord.checklist
      };
    };

    const signatureBuilds: CustomPcProduct[] = THREE_CUSTOM_PCS.map((pc) => {
      const meta = classifySignaturePcMetadata(pc);
      const pricing = getPrebuiltPricingBreakdown(pc.basePrice);
      const matchedParts: Record<string, BuilderPart> = {};
      for (const comp of pc.components || []) {
        const lower = comp.name.toLowerCase();
        const cat = comp.category.toLowerCase();
        const slot =
          cat === 'cpu'
            ? 'cpu'
            : cat.includes('cooler')
            ? 'cooler'
            : cat === 'motherboard'
            ? 'motherboard'
            : cat === 'gpu' || cat === 'graphics'
            ? 'gpu'
            : cat === 'ram' || cat === 'memory'
            ? 'ram'
            : cat === 'ssd' || cat === 'storage'
            ? 'storage'
            : cat === 'case'
            ? 'case'
            : cat === 'psu' || cat.includes('power')
            ? 'psu'
            : cat.includes('os') || cat.includes('operating')
            ? 'os'
            : '';
        if (!slot) continue;
        const cleanedComp = lower.replace(/[^a-z0-9]+/g, ' ').trim();
        const compTokens = new Set(cleanedComp.split(/\s+/).filter((t) => t.length >= 2));
        const candidates = BUILDER_PARTS.filter((bp) => bp.category === slot);
        let bestHit: BuilderPart | undefined;
        let bestScore = -1;
        for (const bp of candidates) {
          const bpClean = bp.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          const bpTokens = bpClean.split(/\s+/).filter((t) => t.length >= 2);
          let overlap = 0;
          for (const tok of bpTokens) {
            if (compTokens.has(tok)) overlap += tok.length >= 4 ? 3 : 1;
          }
          if (cleanedComp.includes(bpClean)) overlap += 20;
          if (overlap > bestScore) {
            bestScore = overlap;
            bestHit = bp;
          }
        }
        if (bestHit && bestScore > 0) matchedParts[slot] = bestHit;
      }
      const compat = evaluateBuildCompatibility(matchedParts, BUILDER_PARTS);
      const enriched: CustomPcProduct = {
        ...pc,
        ...meta,
        assembledMaxPrice: pricing.assembledMaxPrice,
        assembledStartingPrice: pricing.assembledStartingPrice,
        pricingStatus: 'Recently verified',
        lastPriceVerifiedAt: new Date().toISOString(),
        compatibilitySummary: {
          status: compat.status,
          statusLabel: compat.statusLabel,
          summary: compat.summary || 'Curated QTR workshop signature build verified compatible.',
          estimatedWattage: compat.estimatedWattage || 350,
          recommendedPsuWattage: compat.recommendedPsuWattage || 650,
          issues: compat.checks.map((c) => ({
            category: c.category,
            status: c.status,
            detail: c.detail
          }))
        }
      };
      enriched.filterTags = computePrebuiltFilterTags(enriched);
      return attachReviewState(enriched);
    });

    const researchedBuilds = RESEARCHED_BLUEPRINTS.map((bp) =>
      attachReviewState(buildFromBlueprint(bp, liveMap))
    );

    const customDrafts: CustomPcProduct[] = (dbState.customPrebuiltDrafts || []).map((draft) => {
      const bp: ResearchedPrebuiltBlueprint = {
        id: draft.id,
        name: draft.name,
        tagline: draft.tagline,
        shortDescription: draft.shortDescription,
        tier: draft.tier,
        categoryTier: draft.categoryTier,
        useCaseTags: draft.useCaseTags,
        resolution: draft.resolution,
        accentColor: 'blue',
        badge: draft.categoryTier,
        description: draft.description,
        aboutParagraphs: [draft.description],
        targetAudience: draft.targetAudience,
        researchSummary: `Admin-staged build draft created by ${draft.createdBy}.`,
        partIds: draft.partIds,
        features: draft.features
      };
      const built = buildFromBlueprint(bp, liveMap);
      built.isCustomDraft = true;
      return attachReviewState(built);
    });

    return [...signatureBuilds, ...researchedBuilds, ...customDrafts];
  }

  public async getPublicPrebuilts(): Promise<CustomPcProduct[]> {
    const all = await this.getAllPrebuilts();
    return all
      .filter((pc) => isPrebuiltPubliclyVisible(pc))
      .map((pc) => this.sanitizePrebuiltForPublic(pc));
  }

  public async getPrebuiltById(id: string): Promise<CustomPcProduct | undefined> {
    const normalized = id.toLowerCase().replace(/_/g, '-');
    const all = await this.getAllPrebuilts();
    return all.find(
      (pc) => pc.id.toLowerCase() === normalized || pc.name.toLowerCase().replace(/\s+/g, '-') === normalized
    );
  }

  public async getPublicPrebuiltById(id: string): Promise<CustomPcProduct | undefined> {
    const pc = await this.getPrebuiltById(id);
    if (!pc || !isPrebuiltPubliclyVisible(pc)) return undefined;
    return pc;
  }

  public async reviewPrebuiltManually(params: {
    prebuiltId: string;
    action: PrebuiltReviewAction;
    actorEmail: string;
    actorType: ReviewActorType;
    reviewNotes?: string;
    checklist?: Partial<PrebuiltReviewChecklist>;
  }): Promise<{
    prebuilt: CustomPcProduct;
    reviewRecord: PrebuiltReviewRecord;
    summary: ReturnType<typeof summarizePrebuiltReviews>;
  }> {
    const target = await this.getPrebuiltById(params.prebuiltId);
    if (!target) {
      throw new Error(`Prebuilt PC "${params.prebuiltId}" was not found.`);
    }

    const dbState = readDatabase();
    dbState.prebuiltReviews = dbState.prebuiltReviews || {};

    const updatedRecord = applyManualPrebuiltReviewDecision({
      prebuilt: target,
      currentRecord: dbState.prebuiltReviews[target.id],
      action: params.action,
      actorEmail: params.actorEmail,
      actorType: params.actorType,
      reviewNotes: params.reviewNotes,
      checklist: params.checklist
    });

    dbState.prebuiltReviews[target.id] = updatedRecord;
    writeDatabase(dbState);

    appendSecurityLog({
      actorEmail: updatedRecord.reviewedBy || params.actorEmail,
      action: `manual_prebuilt_${params.action}`,
      target: target.id,
      outcome: 'allowed',
      detail: `Review status -> ${updatedRecord.reviewStatus} (published=${updatedRecord.published})`
    });

    const refreshedAll = await this.getAllPrebuilts();
    const updatedPrebuilt = refreshedAll.find((p) => p.id === target.id) || {
      ...target,
      reviewStatus: updatedRecord.reviewStatus,
      published: updatedRecord.published,
      reviewedBy: updatedRecord.reviewedBy,
      reviewedAt: updatedRecord.reviewedAt,
      reviewNotes: updatedRecord.reviewNotes,
      reviewSource: updatedRecord.reviewSource,
      reviewChecklist: updatedRecord.checklist
    };

    return {
      prebuilt: updatedPrebuilt,
      reviewRecord: updatedRecord,
      summary: summarizePrebuiltReviews(refreshedAll)
    };
  }

  public async createCustomPrebuiltDraft(
    payload: {
      name: string;
      tagline: string;
      categoryTier: 'Budget' | 'Mid-range' | 'High performance' | 'Specialist';
      resolution: '1080p' | '1440p' | '1440p high refresh / 4K';
      useCaseTags?: string[];
      description?: string;
      targetAudience?: string;
      partIds: CustomPrebuiltDraft['partIds'];
    },
    actorEmail: string
  ): Promise<{ prebuilt: CustomPcProduct; reviewRecord: PrebuiltReviewRecord }> {
    const name = String(payload.name || '').trim();
    if (!name || name.length < 3) {
      throw new Error('Prebuilt PC name must be at least 3 characters.');
    }
    const slug = `draft-${name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')}-${Date.now().toString(36).slice(-4)}`;

    const requiredSlots: Array<keyof CustomPrebuiltDraft['partIds']> = [
      'cpu',
      'cooler',
      'motherboard',
      'gpu',
      'ram',
      'storage',
      'case',
      'psu',
      'os'
    ];
    for (const slot of requiredSlots) {
      const partId = String(payload.partIds?.[slot] || '').trim();
      if (!partId || !PART_MAP.has(partId)) {
        throw new Error(`Valid component partId is required for slot "${slot}".`);
      }
    }

    const now = new Date().toISOString();
    const draft: CustomPrebuiltDraft = {
      id: slug,
      name,
      tagline: String(payload.tagline || 'Custom workshop prebuilt configuration staged for manual review').trim(),
      shortDescription: String(payload.tagline || name).trim(),
      tier: `${payload.categoryTier || 'Mid-range'} Custom Draft`,
      categoryTier: payload.categoryTier || 'Mid-range',
      resolution: payload.resolution || '1440p',
      useCaseTags:
        Array.isArray(payload.useCaseTags) && payload.useCaseTags.length > 0
          ? payload.useCaseTags
          : ['Gaming', 'Productivity'],
      description:
        String(payload.description || '').trim() ||
        `${name} — custom QTR specification staged for manual technician compatibility, pricing, and photo verification before publishing.`,
      targetAudience:
        String(payload.targetAudience || '').trim() ||
        'Customers seeking an assembled and tested desktop system.',
      partIds: payload.partIds,
      features: [
        `CPU: ${PART_MAP.get(payload.partIds.cpu)?.name || payload.partIds.cpu}`,
        `GPU: ${PART_MAP.get(payload.partIds.gpu)?.name || payload.partIds.gpu}`,
        `Memory: ${PART_MAP.get(payload.partIds.ram)?.name || payload.partIds.ram}`,
        'Full Assembly & Testing included'
      ],
      createdBy: actorEmail,
      createdAt: now,
      updatedAt: now
    };

    const reviewRecord: PrebuiltReviewRecord = {
      prebuiltId: draft.id,
      reviewStatus: 'pending_review',
      published: false,
      reviewedBy: null,
      reviewedAt: null,
      reviewNotes: 'Newly staged draft. Manual administrator review required before publishing.',
      reviewSource: 'manual_admin',
      checklist: createDefaultChecklist(false),
      updatedAt: now
    };

    const dbState = readDatabase();
    dbState.customPrebuiltDrafts = dbState.customPrebuiltDrafts || [];
    dbState.customPrebuiltDrafts.unshift(draft);
    dbState.prebuiltReviews = dbState.prebuiltReviews || {};
    dbState.prebuiltReviews[draft.id] = reviewRecord;
    writeDatabase(dbState);

    appendSecurityLog({
      actorEmail,
      action: 'create_prebuilt_draft',
      target: draft.id,
      outcome: 'allowed',
      detail: `Staged unpublished prebuilt draft "${draft.name}" in pending_review status`
    });

    const created = await this.getPrebuiltById(draft.id);
    if (!created) {
      throw new Error('Draft saved but could not be loaded cleanly.');
    }
    return { prebuilt: created, reviewRecord };
  }

  public async deleteCustomPrebuiltDraft(prebuiltId: string, actorEmail: string): Promise<boolean> {
    const dbState = readDatabase();
    const existingDrafts = dbState.customPrebuiltDrafts || [];
    const idx = existingDrafts.findIndex((d) => d.id === prebuiltId);
    if (idx === -1) return false;

    existingDrafts.splice(idx, 1);
    dbState.customPrebuiltDrafts = existingDrafts;
    if (dbState.prebuiltReviews && dbState.prebuiltReviews[prebuiltId]) {
      delete dbState.prebuiltReviews[prebuiltId];
    }
    writeDatabase(dbState);

    appendSecurityLog({
      actorEmail,
      action: 'delete_prebuilt_draft',
      target: prebuiltId,
      outcome: 'allowed',
      detail: `Deleted custom prebuilt draft ${prebuiltId}`
    });
    return true;
  }

  public getReviewSummarySync(prebuilts: CustomPcProduct[]) {
    return summarizePrebuiltReviews(prebuilts);
  }

  public sanitizePrebuiltForPublic(pc: CustomPcProduct): CustomPcProduct {
    const pricing = getPrebuiltPricingBreakdown(pc.basePrice);
    const cleanComponents = (pc.components || []).map((c: any) => {
      const { centreComUrl: _ignored, productUrl: _ignored2, ...rest } = c;
      return rest;
    });
    return {
      ...pc,
      assembledMaxPrice: pricing.assembledMaxPrice,
      assembledStartingPrice: pricing.assembledStartingPrice,
      components: cleanComponents,
      filterTags: pc.filterTags || computePrebuiltFilterTags(pc)
    };
  }

  public async runDailyMonitor(options?: {
    triggerSource?: 'daily_scheduler' | 'admin_manual' | 'pre_checkout' | 'startup';
  }): Promise<PrebuiltMonitorSnapshot> {
    const triggerSource = options?.triggerSource || 'admin_manual';
    const builds = await this.getAllPrebuilts();
    const alerts: PrebuiltPriceAlert[] = [];
    const checkedAt = new Date().toISOString();

    for (const build of builds) {
      const prev = this.lastKnownTotals.get(build.id);
      if (typeof prev === 'number' && Math.abs(prev - build.basePrice) >= 1) {
        const delta = build.basePrice - prev;
        alerts.push({
          id: `pba-${Date.now()}-${build.id}`,
          prebuiltId: build.id,
          prebuiltName: build.name,
          severity: Math.abs(delta) >= 50 ? 'warning' : 'info',
          message: `${build.name} component subtotal shifted by ${delta >= 0 ? '+' : ''}A$${delta.toFixed(2)} (from A$${prev.toFixed(2)} to A$${build.basePrice.toFixed(2)}).`,
          previousTotalAUD: prev,
          currentTotalAUD: build.basePrice,
          deltaAUD: delta,
          detectedAt: checkedAt
        });
      }
      if (build.pricingStatus === 'Unavailable' || build.pricingStatus === 'Needs manual review') {
        alerts.push({
          id: `pba-status-${Date.now()}-${build.id}`,
          prebuiltId: build.id,
          prebuiltName: build.name,
          severity: build.pricingStatus === 'Unavailable' ? 'critical' : 'warning',
          message: `${build.name} flagged "${build.pricingStatus}" — ${(build.swapSuggestions || []).length} compatible swap suggestion(s) prepared.`,
          previousTotalAUD: prev ?? build.basePrice,
          currentTotalAUD: build.basePrice,
          deltaAUD: 0,
          detectedAt: checkedAt
        });
      }
      this.lastKnownTotals.set(build.id, build.basePrice);
    }

    const snapshot: PrebuiltMonitorSnapshot = {
      runId: `pbmon-${Date.now()}`,
      checkedAt,
      triggerSource,
      totalPrebuilts: builds.length,
      liveVerifiedCount: builds.filter(
        (b) => b.pricingStatus === 'Live verified' || b.pricingStatus === 'Recently verified'
      ).length,
      needsReviewCount: builds.filter((b) => b.pricingStatus === 'Needs manual review').length,
      unavailableCount: builds.filter((b) => b.pricingStatus === 'Unavailable').length,
      alertsCount: alerts.length,
      alerts,
      builds: builds.map((b) => ({
        prebuiltId: b.id,
        name: b.name,
        basePrice: b.basePrice,
        assembledMaxPrice: b.assembledMaxPrice ?? b.basePrice + ASSEMBLY_MAX_FEE_AUD,
        pricingStatus: b.pricingStatus || 'Recently verified',
        swapCount: (b.swapSuggestions || []).length
      }))
    };

    this.history.unshift(snapshot);
    this.history = this.history.slice(0, 90);
    this.saveHistory();
    return snapshot;
  }

  public getMonitorHistory(): PrebuiltMonitorSnapshot[] {
    return this.history;
  }

  public getLatestMonitorSummary() {
    const latest = this.history[0] || null;
    return {
      lastCheckedAt: latest?.checkedAt || null,
      totalPrebuilts: latest?.totalPrebuilts || THREE_CUSTOM_PCS.length + RESEARCHED_BLUEPRINTS.length,
      liveVerifiedCount: latest?.liveVerifiedCount || 0,
      needsReviewCount: latest?.needsReviewCount || 0,
      unavailableCount: latest?.unavailableCount || 0,
      alertsCount: latest?.alertsCount || 0,
      schedulerIntervalHours: 24
    };
  }
}

export const prebuiltCatalogService = new PrebuiltCatalogService();
