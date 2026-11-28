// Boussole du téléphone (cap magnétique de l'appareil, 0 = nord, sens horaire).
// iOS : il faut demander l'autorisation suite à un geste de l'utilisateur, et le cap est dans webkitCompassHeading.
// Android / Chrome : événement deviceorientationabsolute, cap = 360 - alpha.
export class Compass extends EventTarget {
  constructor() {
    super();
    this.heading = null;
    this.running = false;
    this.onEvent = (e) => {
      let h = null;
      if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading;
      else if (e.absolute && typeof e.alpha === 'number') h = (360 - e.alpha) % 360;
      if (h == null || Number.isNaN(h)) return;
      // Correction de l'orientation de l'écran (paysage).
      const screenAngle = screen.orientation?.angle ?? window.orientation ?? 0;
      this.heading = (h + screenAngle + 360) % 360;
      this.dispatchEvent(new CustomEvent('heading', { detail: this.heading }));
    };
  }

  static get supported() {
    return 'DeviceOrientationEvent' in window;
  }

  /** À appeler depuis un geste utilisateur (toucher un bouton). Renvoie true si la boussole démarre. */
  async start() {
    if (this.running) return true;
    if (!Compass.supported) return false;
    const DOE = window.DeviceOrientationEvent;
    if (typeof DOE.requestPermission === 'function') {
      try {
        if ((await DOE.requestPermission()) !== 'granted') return false;
      } catch {
        return false;
      }
    }
    window.addEventListener('deviceorientationabsolute', this.onEvent);
    window.addEventListener('deviceorientation', this.onEvent);
    this.running = true;
    return true;
  }

  /** Attend une première mesure : certains appareils (PC) annoncent l'API sans avoir de capteur. */
  waitForHeading(ms = 1000) {
    if (this.heading != null) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ok) => {
        clearTimeout(timer);
        this.removeEventListener('heading', onHeading);
        resolve(ok);
      };
      const onHeading = () => done(true);
      const timer = setTimeout(() => done(false), ms);
      this.addEventListener('heading', onHeading);
    });
  }

  stop() {
    window.removeEventListener('deviceorientationabsolute', this.onEvent);
    window.removeEventListener('deviceorientation', this.onEvent);
    this.running = false;
    this.heading = null;
  }
}
