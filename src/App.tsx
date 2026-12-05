import { useState } from 'react';
import { PhoneRemoteView } from './components/PhoneRemoteView';
import { TvReceiverView } from './components/TvReceiverView';
import type { AppMode } from './types/cast';
import { detectInitialRoute, saveManualMode } from './utils/deviceDetect';

export default function App() {
  const [initialConfig] = useState(() => detectInitialRoute());

  const [mode, setMode] = useState<AppMode>(initialConfig.mode);
  const [pairCode, setPairCode] = useState<string | null>(initialConfig.pairCode);

  const handleManualSwitch = (nextMode: AppMode) => {
    saveManualMode(nextMode);
    if (nextMode === 'tv') {
      setPairCode(null);
    }
    if (window.location.search) {
      window.history.replaceState({}, '', window.location.pathname);
    }
    setMode(nextMode);
  };

  if (mode === 'tv') {
    return <TvReceiverView onSwitchToPhone={() => handleManualSwitch('phone')} />;
  }

  return (
    <PhoneRemoteView
      initialPairCode={pairCode}
      onSwitchToTv={() => handleManualSwitch('tv')}
    />
  );
}
