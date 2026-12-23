
import { useState, useSyncExternalStore } from 'react';
import { Download, X } from 'lucide-react';
import {
  getInstallSnapshot,
  installApp,
  subscribeInstall,
} from './install';

type Props = {
  placement: 'floating' | 'navbar' | 'menu';
  dismissible?: boolean;
  animated?: boolean;
};

export default function InstallPill({
  placement,
  dismissible = false,
  animated = false,
}: Props) {
  const snapshot = useSyncExternalStore(
    subscribeInstall,
    getInstallSnapshot,
    getInstallSnapshot,
  );

  const [dismissed, setDismissed] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  if (snapshot.installed || dismissed) return null;
  if (!snapshot.available && !snapshot.manual) return null;

  const handleInstall = async () => {
    if (snapshot.available) {
      try {
        const accepted = await installApp();
      if (!accepted) setShowHelp(true);
      } catch (error) {
        console.error('INFLIX installation failed:', error);
      }
      return;
    }

    setShowHelp((current) => !current);
  };

  const helpText = {
    ios: 'Open the Share menu in Safari, then choose “Add to Home Screen”.',
    'mac-safari': 'In Safari, open the File menu and choose “Add to Dock”.',
    'android-chrome': 'Open Chrome’s three-dot menu, choose “Install app” or “Add to Home screen”, then follow the instructions.',
    'desktop-chrome': 'Open Chrome’s three-dot menu, choose “Cast, save and share”, then select “Install page as app” or “Install INFLIX”.',
  }[snapshot.manual ?? 'desktop-chrome'];

  if (placement === 'menu') {
    return (
      <>
        <button type="button" className="room-install" role="menuitem" onClick={handleInstall}>
          <Download size={16} />
          Install INFLIX
        </button>
        {showHelp && <p className="room-install" role="status">{helpText}</p>}
      </>
    );
  }

  if (placement === 'navbar') {
    return (
      <div className="inflix-install-wrap inflix-install-navbar">
        <div className="inflix-install-content">
          <button
            className="inflix-install-icon-button"
            type="button"
            onClick={handleInstall}
            aria-label="Install INFLIX"
            title="Install INFLIX"
          >
            <img src="/inflix-mark.svg" alt="" />
          </button>
          <button
            className="inflix-install-label-button"
            type="button"
            onClick={handleInstall}
          >
            Install INFLIX
          </button>
        </div>
        {showHelp && (
          <div className="inflix-install-help" role="status">
            {helpText}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={[
        'inflix-install-wrap',
        'inflix-install-floating',
        animated ? 'inflix-install-animated' : '',
      ].filter(Boolean).join(' ')}
    >
      <div className="inflix-install-content">
        <div className="inflix-install-banner-logo">
          <img src="/inflix-mark.svg" alt="" />
        </div>

        <div className="inflix-install-banner-copy">
          <h3>Bring movie night closer.</h3>
          <p>
            Feel every moment together. Install INFLIX for a more immersive
            experience.
          </p>
        </div>

        <button
          className="inflix-install-banner-action"
          type="button"
          onClick={handleInstall}
          aria-label="Install INFLIX"
        >
          <Download size={21} strokeWidth={2} />
          <span>Install INFLIX</span>
        </button>

        {dismissible && (
          <button
            className="inflix-install-dismiss"
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss install prompt"
            title="Dismiss"
          >
            <X size={15} />
          </button>
        )}
      </div>

      {showHelp && (
        <div className="inflix-install-help" role="status">
          {helpText}
        </div>
      )}
    </div>
  );
}
