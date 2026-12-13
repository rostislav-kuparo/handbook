import { useEffect, useState } from 'react';
import type { Step } from './hand/phrases';
import { hasHand, loadHand, useHand, HAND_FONT } from './hand/store';
import { Onboarding } from './onboarding/Onboarding';
import { platform } from './platform';
import { loadSettings, useSettings } from './settings';
import { Chips, ModalHost, useSpecular } from './ui/overlay';
import { Workspace } from './workspace/Workspace';

type Screen = { kind: 'loading' } | { kind: 'learn'; more?: Step[] } | { kind: 'work' };

export function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'loading' });
  const settings = useSettings();
  useHand();
  useSpecular();

  useEffect(() => {
    void Promise.all([loadSettings(), loadHand()]).then(() => setScreen(hasHand() ? { kind: 'work' } : { kind: 'learn' }));
  }, []);

  // Theme: as Windows says, unless chosen; the window buttons follow.
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = settings.theme === 'dark' || (settings.theme === 'system' && mq.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    platform.setTheme?.(settings.theme);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings.theme]);

  return (
    <div style={{ ['--hand' as string]: HAND_FONT, height: '100%' }}>
      {screen.kind === 'learn' ? (
        <>
          <div className="titlebar" />
          <Onboarding
            key={screen.more ? 'more' : 'first'}
            more={screen.more}
            onDone={() => setScreen({ kind: 'work' })}
            onCancel={() => setScreen({ kind: 'work' })}
          />
        </>
      ) : screen.kind === 'work' ? (
        <Workspace onMore={(more) => setScreen({ kind: 'learn', more })} onRestart={() => setScreen({ kind: 'learn' })} />
      ) : (
        <div className="titlebar" />
      )}
      <Chips />
      <ModalHost />
    </div>
  );
}
