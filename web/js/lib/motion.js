// The animations switch. The few animations left live in css/motion.css; the switch
// adds html.no-motion, which stops them (the radar beam, the search sonar, the boot mark).

const KEY = 'matchroom-motion';

export const motionEnabled = () => {
  try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; }
};

/** Turn the interface animations on or off; remembered in this browser profile. */
export function setMotion(enabled) {
  localStorage.setItem(KEY, enabled ? 'on' : 'off');
  document.documentElement.classList.toggle('no-motion', !enabled);
}

/** Apply the saved switch once at boot. */
export function startMotion() {
  document.documentElement.classList.toggle('no-motion', !motionEnabled());
}
