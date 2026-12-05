// Fills the demo seller's catalogue with a custom-PC parts shop (GPUs, CPUs, RAM, storage and more).
// Run after `npm run db:seed`. Safe to repeat: it does nothing once the catalogue exists.
import { migrate } from './migrate.ts'
import { db, tx } from '../src/shared.ts'

const sellerId = '10000000-0000-4000-8000-000000000002'

type Spec = Record<string, string | number | boolean>
// [sku, title, category, asking RM, floor RM, stock, reorder level, condition, specs]
type Part = readonly [string, string, string, number, number, number, number, 'new' | 'open box' | 'used', Spec]

const parts: Part[] = [
  // Graphics cards
  ['GPU-4090', 'ASUS ROG Strix GeForce RTX 4090 24GB', 'gpu', 8999, 8300, 2, 1, 'new', { brand: 'ASUS', chipset: 'RTX 4090', vram_gb: 24, tdp_w: 450, length_mm: 357 }],
  ['GPU-4080S', 'Gigabyte RTX 4080 Super Gaming OC 16GB', 'gpu', 5199, 4800, 3, 1, 'new', { brand: 'Gigabyte', chipset: 'RTX 4080 Super', vram_gb: 16, tdp_w: 320, length_mm: 342 }],
  ['GPU-4070TS', 'MSI RTX 4070 Ti Super Ventus 3X 16GB', 'gpu', 3899, 3600, 4, 2, 'new', { brand: 'MSI', chipset: 'RTX 4070 Ti Super', vram_gb: 16, tdp_w: 285, length_mm: 308 }],
  ['GPU-4070S', 'Zotac RTX 4070 Super Twin Edge 12GB', 'gpu', 2999, 2750, 6, 2, 'new', { brand: 'Zotac', chipset: 'RTX 4070 Super', vram_gb: 12, tdp_w: 220, length_mm: 231 }],
  ['GPU-4060TI', 'Palit RTX 4060 Ti Dual 8GB', 'gpu', 1749, 1600, 7, 3, 'new', { brand: 'Palit', chipset: 'RTX 4060 Ti', vram_gb: 8, tdp_w: 160, length_mm: 245 }],
  ['GPU-4060', 'Gigabyte RTX 4060 Eagle OC 8GB', 'gpu', 1329, 1200, 9, 3, 'new', { brand: 'Gigabyte', chipset: 'RTX 4060', vram_gb: 8, tdp_w: 115, length_mm: 272 }],
  ['GPU-3060', 'MSI RTX 3060 Ventus 2X 12GB', 'gpu', 1099, 950, 2, 2, 'used', { brand: 'MSI', chipset: 'RTX 3060', vram_gb: 12, tdp_w: 170, length_mm: 235, warranty_months: 3 }],
  ['GPU-7900XTX', 'Sapphire Nitro+ RX 7900 XTX 24GB', 'gpu', 4599, 4250, 2, 1, 'new', { brand: 'Sapphire', chipset: 'RX 7900 XTX', vram_gb: 24, tdp_w: 355, length_mm: 320 }],
  ['GPU-7800XT', 'PowerColor Hellhound RX 7800 XT 16GB', 'gpu', 2499, 2300, 4, 2, 'new', { brand: 'PowerColor', chipset: 'RX 7800 XT', vram_gb: 16, tdp_w: 263, length_mm: 320 }],
  ['GPU-7700XT', 'XFX Speedster QICK 319 RX 7700 XT 12GB', 'gpu', 1999, 1820, 5, 2, 'new', { brand: 'XFX', chipset: 'RX 7700 XT', vram_gb: 12, tdp_w: 245, length_mm: 340 }],
  ['GPU-7600', 'ASRock Challenger RX 7600 8GB', 'gpu', 1089, 990, 8, 3, 'new', { brand: 'ASRock', chipset: 'RX 7600', vram_gb: 8, tdp_w: 165, length_mm: 269 }],
  ['GPU-A770', 'Intel Arc A770 Limited Edition 16GB', 'gpu', 1149, 1000, 3, 2, 'open box', { brand: 'Intel', chipset: 'Arc A770', vram_gb: 16, tdp_w: 225, length_mm: 270 }],

  // Processors
  ['CPU-7800X3D', 'AMD Ryzen 7 7800X3D', 'cpu', 1799, 1670, 6, 2, 'new', { brand: 'AMD', socket: 'AM5', cores: 8, threads: 16, tdp_w: 120 }],
  ['CPU-7950X3D', 'AMD Ryzen 9 7950X3D', 'cpu', 2599, 2420, 3, 1, 'new', { brand: 'AMD', socket: 'AM5', cores: 16, threads: 32, tdp_w: 120 }],
  ['CPU-7600X', 'AMD Ryzen 5 7600X', 'cpu', 849, 780, 10, 3, 'new', { brand: 'AMD', socket: 'AM5', cores: 6, threads: 12, tdp_w: 105 }],
  ['CPU-7700X', 'AMD Ryzen 7 7700X', 'cpu', 1229, 1130, 7, 3, 'new', { brand: 'AMD', socket: 'AM5', cores: 8, threads: 16, tdp_w: 105 }],
  ['CPU-5800X3D', 'AMD Ryzen 7 5800X3D', 'cpu', 1299, 1180, 4, 2, 'new', { brand: 'AMD', socket: 'AM4', cores: 8, threads: 16, tdp_w: 105 }],
  ['CPU-5600', 'AMD Ryzen 5 5600 with cooler', 'cpu', 439, 395, 14, 4, 'new', { brand: 'AMD', socket: 'AM4', cores: 6, threads: 12, tdp_w: 65 }],
  ['CPU-14900K', 'Intel Core i9-14900K', 'cpu', 2399, 2230, 4, 2, 'new', { brand: 'Intel', socket: 'LGA1700', cores: 24, threads: 32, tdp_w: 125 }],
  ['CPU-14700K', 'Intel Core i7-14700K', 'cpu', 1699, 1560, 6, 2, 'new', { brand: 'Intel', socket: 'LGA1700', cores: 20, threads: 28, tdp_w: 125 }],
  ['CPU-14600K', 'Intel Core i5-14600K', 'cpu', 1199, 1100, 8, 3, 'new', { brand: 'Intel', socket: 'LGA1700', cores: 14, threads: 20, tdp_w: 125 }],
  ['CPU-12400F', 'Intel Core i5-12400F', 'cpu', 479, 430, 12, 4, 'new', { brand: 'Intel', socket: 'LGA1700', cores: 6, threads: 12, tdp_w: 65 }],

  // Motherboards
  ['MB-X670E', 'ASUS ROG Strix X670E-E Gaming WiFi', 'motherboard', 1899, 1740, 3, 1, 'new', { brand: 'ASUS', socket: 'AM5', chipset: 'X670E', form_factor: 'ATX', memory_type: 'DDR5' }],
  ['MB-B650', 'MSI MAG B650 Tomahawk WiFi', 'motherboard', 949, 870, 6, 2, 'new', { brand: 'MSI', socket: 'AM5', chipset: 'B650', form_factor: 'ATX', memory_type: 'DDR5' }],
  ['MB-B650M', 'Gigabyte B650M Aorus Elite AX', 'motherboard', 799, 730, 5, 2, 'new', { brand: 'Gigabyte', socket: 'AM5', chipset: 'B650', form_factor: 'mATX', memory_type: 'DDR5' }],
  ['MB-B550', 'ASRock B550M Pro4', 'motherboard', 369, 330, 9, 3, 'new', { brand: 'ASRock', socket: 'AM4', chipset: 'B550', form_factor: 'mATX', memory_type: 'DDR4' }],
  ['MB-Z790', 'ASUS TUF Gaming Z790-Plus WiFi', 'motherboard', 1249, 1150, 4, 2, 'new', { brand: 'ASUS', socket: 'LGA1700', chipset: 'Z790', form_factor: 'ATX', memory_type: 'DDR5' }],
  ['MB-B760', 'MSI PRO B760M-A WiFi DDR4', 'motherboard', 559, 500, 7, 3, 'new', { brand: 'MSI', socket: 'LGA1700', chipset: 'B760', form_factor: 'mATX', memory_type: 'DDR4' }],
  ['MB-B760ITX', 'Gigabyte B760I Aorus Pro DDR5', 'motherboard', 899, 820, 2, 1, 'new', { brand: 'Gigabyte', socket: 'LGA1700', chipset: 'B760', form_factor: 'ITX', memory_type: 'DDR5' }],

  // Memory
  ['RAM-D5-32-6000', 'G.Skill Trident Z5 RGB 32GB (2x16) DDR5-6000 CL30', 'memory', 599, 545, 12, 4, 'new', { brand: 'G.Skill', type: 'DDR5', capacity_gb: 32, speed_mhz: 6000 }],
  ['RAM-D5-64-6000', 'Corsair Vengeance 64GB (2x32) DDR5-6000 CL30', 'memory', 1099, 1010, 5, 2, 'new', { brand: 'Corsair', type: 'DDR5', capacity_gb: 64, speed_mhz: 6000 }],
  ['RAM-D5-16-5600', 'Kingston Fury Beast 16GB DDR5-5600', 'memory', 289, 260, 15, 5, 'new', { brand: 'Kingston', type: 'DDR5', capacity_gb: 16, speed_mhz: 5600 }],
  ['RAM-D4-16-3200', 'Corsair Vengeance LPX 16GB (2x8) DDR4-3200', 'memory', 189, 165, 20, 6, 'new', { brand: 'Corsair', type: 'DDR4', capacity_gb: 16, speed_mhz: 3200 }],
  ['RAM-D4-32-3600', 'TeamGroup T-Force Delta RGB 32GB (2x16) DDR4-3600', 'memory', 329, 295, 8, 3, 'new', { brand: 'TeamGroup', type: 'DDR4', capacity_gb: 32, speed_mhz: 3600 }],
  ['RAM-D4-8-3200', 'Crucial 8GB DDR4-3200 (pulled from builds)', 'memory', 55, 40, 18, 6, 'used', { brand: 'Crucial', type: 'DDR4', capacity_gb: 8, speed_mhz: 3200 }],

  // Storage
  ['SSD-990PRO-2T', 'Samsung 990 Pro 2TB NVMe Gen4', 'storage', 779, 710, 10, 3, 'new', { brand: 'Samsung', kind: 'NVMe SSD', capacity_gb: 2000, interface: 'PCIe 4.0' }],
  ['SSD-990PRO-1T', 'Samsung 990 Pro 1TB NVMe Gen4', 'storage', 439, 395, 14, 4, 'new', { brand: 'Samsung', kind: 'NVMe SSD', capacity_gb: 1000, interface: 'PCIe 4.0' }],
  ['SSD-SN850X-1T', 'WD Black SN850X 1TB NVMe Gen4', 'storage', 399, 360, 11, 4, 'new', { brand: 'WD', kind: 'NVMe SSD', capacity_gb: 1000, interface: 'PCIe 4.0' }],
  ['SSD-P3-500', 'Crucial P3 500GB NVMe Gen3', 'storage', 149, 130, 22, 6, 'new', { brand: 'Crucial', kind: 'NVMe SSD', capacity_gb: 500, interface: 'PCIe 3.0' }],
  ['SSD-T5500-4T', 'Crucial T500 4TB NVMe Gen4', 'storage', 1399, 1290, 3, 1, 'new', { brand: 'Crucial', kind: 'NVMe SSD', capacity_gb: 4000, interface: 'PCIe 4.0' }],
  ['SSD-870EVO-1T', 'Samsung 870 EVO 1TB SATA', 'storage', 389, 350, 9, 3, 'new', { brand: 'Samsung', kind: 'SATA SSD', capacity_gb: 1000, interface: 'SATA' }],
  ['HDD-BAR-4T', 'Seagate Barracuda 4TB 5400rpm', 'storage', 389, 350, 7, 3, 'new', { brand: 'Seagate', kind: 'HDD', capacity_gb: 4000, interface: 'SATA' }],
  ['HDD-IW-8T', 'Seagate IronWolf 8TB NAS drive', 'storage', 799, 730, 4, 2, 'new', { brand: 'Seagate', kind: 'HDD', capacity_gb: 8000, interface: 'SATA' }],

  // Power supplies
  ['PSU-RM1000X', 'Corsair RM1000x 1000W 80+ Gold fully modular', 'psu', 779, 710, 5, 2, 'new', { brand: 'Corsair', watts: 1000, rating: '80+ Gold', modular: 'full' }],
  ['PSU-RM850X', 'Corsair RM850x 850W 80+ Gold fully modular', 'psu', 619, 565, 8, 3, 'new', { brand: 'Corsair', watts: 850, rating: '80+ Gold', modular: 'full' }],
  ['PSU-MWE750', 'Cooler Master MWE Gold 750W V2', 'psu', 399, 360, 10, 3, 'new', { brand: 'Cooler Master', watts: 750, rating: '80+ Gold', modular: 'full' }],
  ['PSU-FOCUS650', 'Seasonic Focus GX-650 650W', 'psu', 439, 395, 6, 2, 'new', { brand: 'Seasonic', watts: 650, rating: '80+ Gold', modular: 'full' }],
  ['PSU-SFX750', 'Corsair SF750 750W SFX Platinum', 'psu', 729, 670, 2, 1, 'new', { brand: 'Corsair', watts: 750, rating: '80+ Platinum', modular: 'full', form_factor: 'SFX' }],
  ['PSU-BQ550', 'be quiet! System Power 10 550W', 'psu', 229, 200, 12, 4, 'new', { brand: 'be quiet!', watts: 550, rating: '80+ Bronze', modular: 'none' }],

  // Cases
  ['CASE-H9', 'NZXT H9 Flow Mid Tower (black)', 'case', 799, 730, 4, 2, 'new', { brand: 'NZXT', form_factor: 'ATX', color: 'black', side_panel: 'glass' }],
  ['CASE-4000D', 'Corsair 4000D Airflow (white)', 'case', 459, 410, 8, 3, 'new', { brand: 'Corsair', form_factor: 'ATX', color: 'white', side_panel: 'glass' }],
  ['CASE-P400A', 'Phanteks Eclipse P400A', 'case', 349, 315, 7, 3, 'new', { brand: 'Phanteks', form_factor: 'ATX', color: 'black', side_panel: 'glass' }],
  ['CASE-A4H2O', 'Dan Case A4-H2O ITX', 'case', 1099, 1000, 1, 1, 'new', { brand: 'Dan Cases', form_factor: 'ITX', color: 'silver' }],
  ['CASE-Q500L', 'Cooler Master Q500L (shop display unit)', 'case', 179, 140, 1, 1, 'used', { brand: 'Cooler Master', form_factor: 'ATX', color: 'black' }],
  ['CASE-LANC3', 'Lian Li Lancool 3 Mesh', 'case', 599, 545, 5, 2, 'new', { brand: 'Lian Li', form_factor: 'ATX', color: 'black', side_panel: 'glass' }],

  // CPU coolers
  ['CLR-NHD15', 'Noctua NH-D15 chromax.black', 'cooler', 489, 445, 5, 2, 'new', { brand: 'Noctua', type: 'air', sockets: 'AM4/AM5/LGA1700', height_mm: 165 }],
  ['CLR-AK620', 'DeepCool AK620', 'cooler', 259, 230, 9, 3, 'new', { brand: 'DeepCool', type: 'air', sockets: 'AM4/AM5/LGA1700', height_mm: 160 }],
  ['CLR-PS120', 'Thermalright Peerless Assassin 120 SE', 'cooler', 139, 120, 14, 4, 'new', { brand: 'Thermalright', type: 'air', sockets: 'AM4/AM5/LGA1700', height_mm: 155 }],
  ['CLR-H150I', 'Corsair iCUE H150i Elite 360mm AIO', 'cooler', 799, 730, 3, 1, 'new', { brand: 'Corsair', type: 'AIO 360mm', sockets: 'AM4/AM5/LGA1700' }],
  ['CLR-LF3-240', 'Arctic Liquid Freezer III 240mm AIO', 'cooler', 369, 335, 6, 2, 'new', { brand: 'Arctic', type: 'AIO 240mm', sockets: 'AM4/AM5/LGA1700' }],

  // Fans
  ['FAN-P12-3', 'Arctic P12 PWM PST 120mm (3-pack)', 'fans', 59, 48, 30, 10, 'new', { brand: 'Arctic', size_mm: 120, pack: 3 }],
  ['FAN-LL120-3', 'Lian Li UNI Fan SL120 V2 RGB (3-pack)', 'fans', 289, 260, 8, 3, 'new', { brand: 'Lian Li', size_mm: 120, pack: 3, rgb: true }],

  // Peripherals and displays
  ['MON-27QHD', 'LG UltraGear 27GP850 27" QHD 165Hz', 'monitor', 1249, 1130, 4, 2, 'new', { brand: 'LG', size_in: 27, resolution: '2560x1440', refresh_hz: 165 }],
  ['MON-24FHD', 'AOC 24G2 24" FHD 144Hz', 'monitor', 529, 475, 8, 3, 'new', { brand: 'AOC', size_in: 24, resolution: '1920x1080', refresh_hz: 144 }],
  ['MON-34UW', 'Gigabyte M34WQ 34" ultrawide 144Hz', 'monitor', 1499, 1370, 2, 1, 'open box', { brand: 'Gigabyte', size_in: 34, resolution: '3440x1440', refresh_hz: 144 }],
  ['KB-K70', 'Corsair K70 RGB TKL mechanical keyboard', 'peripheral', 459, 410, 6, 2, 'new', { brand: 'Corsair', kind: 'keyboard', layout: 'TKL' }],
  ['KB-KEYCHRON', 'Keychron Q1 Pro wireless keyboard', 'peripheral', 679, 620, 3, 1, 'new', { brand: 'Keychron', kind: 'keyboard', layout: '75%' }],
  ['MS-GPX2', 'Logitech G Pro X Superlight 2', 'peripheral', 559, 510, 7, 3, 'new', { brand: 'Logitech', kind: 'mouse', wireless: true }],
  ['HS-ARCTIS', 'SteelSeries Arctis Nova 7 wireless headset', 'peripheral', 699, 640, 4, 2, 'new', { brand: 'SteelSeries', kind: 'headset', wireless: true }],

  // Networking and accessories
  ['NET-AX210', 'Intel AX210 WiFi 6E PCIe card', 'networking', 89, 75, 15, 5, 'new', { brand: 'Intel', kind: 'wifi card', standard: 'WiFi 6E' }],
  ['NET-ROUTER', 'TP-Link Archer AX55 WiFi 6 router', 'networking', 289, 255, 6, 2, 'new', { brand: 'TP-Link', kind: 'router', standard: 'WiFi 6' }],
  ['ACC-PASTE', 'Thermal Grizzly Kryonaut 5.5g thermal paste', 'accessory', 39, 30, 25, 8, 'new', { brand: 'Thermal Grizzly', kind: 'thermal paste' }],
  ['ACC-GPUBRACE', 'Graphics card support bracket', 'accessory', 29, 20, 0, 5, 'new', { brand: 'Generic', kind: 'gpu support' }],
  ['ACC-CABLE-12VHPWR', 'Corsair 12VHPWR PCIe 5.0 600W cable', 'accessory', 79, 65, 10, 4, 'new', { brand: 'Corsair', kind: 'cable' }],
  ['ACC-SCREWS', 'PC build screw and standoff kit', 'accessory', 15, 9, 40, 10, 'new', { brand: 'Generic', kind: 'hardware' }],
]

// Bundles for buyers who want a whole machine.
const drafts: Part[] = [
  ['BND-1080P', 'Starter 1080p gaming bundle (Ryzen 5 5600 + B550M + 16GB + RX 7600)', 'bundle', 2099, 1900, 3, 1, 'new', { brand: 'Mixed', target: '1080p gaming' }],
  ['BND-1440P', '1440p performance bundle (Ryzen 7 7700X + B650 + 32GB DDR5 + RTX 4070 Super)', 'bundle', 5299, 4850, 2, 1, 'new', { brand: 'Mixed', target: '1440p gaming' }],
]

try {
  await migrate()
  const { rowCount: hasSeller } = await db.query('SELECT 1 FROM accounts WHERE id = $1', [sellerId])
  if (!hasSeller) throw new Error('Run `npm run db:seed` first.')
  const { rowCount: exists } = await db.query("SELECT 1 FROM listings WHERE seller_id = $1 AND attributes LIKE '%GPU-4090%'", [sellerId])
  if (exists) {
    console.log('PC parts catalogue already seeded.')
  } else {
    await tx(async c => {
      const add = async ([sku, title, category, ask, floor, stock, reorder, condition, specs]: Part, status: 'published' | 'draft') => {
        if (floor > ask) throw new Error(`${sku}: floor above asking price`)
        await c.query(`INSERT INTO listings
          (seller_id, title, description, category, location, attributes, asking_minor, floor_minor, status)
          VALUES ($1, $2, $3, $4, 'Kuala Lumpur', $5, $6, $7, $8)`, [
          sellerId, title, `${title}. Condition: ${condition}.`, category,
          JSON.stringify({ sku, stock, reorderLevel: reorder, condition, ...specs }), ask * 100, floor * 100, status,
        ])
      }
      for (const part of parts) await add(part, 'published')
      for (const bundle of drafts) await add(bundle, 'draft')
    })
    console.log(`Seeded ${parts.length} published parts and ${drafts.length} draft bundles.`)
  }
} finally {
  await db.end()
}
