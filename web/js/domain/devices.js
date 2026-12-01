// Readable names for the device ids Forts writes into replays (top_builds, losses).
// Unknown ids fall back to a tidied id, so new devices still read reasonably.
const NAMES = {
  machinegun: ['Пулемёт', 'Machine Gun'], minigun: ['Миниган', 'Minigun'], sniper: ['Снайпер', 'Sniper'],
  sniper2: ['Тяжёлый снайпер', 'Heavy Sniper'], cannon: ['Пушка', 'Cannon'], cannon20mm: ['20-мм пушка', '20mm Cannon'],
  mortar: ['Миномёт', 'Mortar'], mortar2: ['Тяжёлый миномёт', 'Heavy Mortar'], missile: ['Рой ракет', 'Swarm Missiles'],
  missile2: ['Боеголовка', 'Warhead'], laser: ['Лазер', 'Plasma Laser'], firebeam: ['Огненный луч', 'Firebeam'],
  flak: ['Зенитка', 'Flak'], shotgun: ['Дробовик', 'Shotgun'], rocket: ['Ракета', 'Rocket'], rocketemp: ['ЭМИ-ракета', 'EMP Rocket'],
  howitzer: ['Гаубица', 'Howitzer'], buzzsaw: ['Пила', 'Buzzsaw'], magnabeam: ['Магнитный луч', 'Magnabeam'],
  mine: ['Шахта', 'Metal Mine'], mine2: ['Глубокая шахта', 'Deep Mine'], turbine: ['Турбина', 'Wind Turbine'],
  solarpanel: ['Солнечная панель', 'Solar Panel'], battery: ['Аккумулятор', 'Battery'], store: ['Склад металла', 'Metal Store'],
  sandbags: ['Мешки с песком', 'Sandbags'], workshop: ['Мастерская', 'Workshop'], factory: ['Фабрика', 'Factory'],
  armoury: ['Арсенал', 'Armoury'], upgrade: ['Центр улучшений', 'Upgrade Centre'], munitions: ['Завод боеприпасов', 'Munitions Plant'],
};

export function deviceName(id, language = 'ru') {
  const known = NAMES[String(id || '').toLowerCase()];
  if (known) return known[language === 'en' ? 1 : 0];
  const tidy = String(id || '—').replace(/[_-]+/g, ' ').replace(/(\D)(\d)/g, '$1 $2').trim();
  return tidy.charAt(0).toUpperCase() + tidy.slice(1);
}
