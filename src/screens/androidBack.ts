import { createContext, useContext, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import { BackHandler, Platform } from 'react-native';

// Android routes Back to the open Modal instead of BackHandler. Only the
// foremost reader owns that modal's callback, including nested attachments.
export const ModalBack = createContext<MutableRefObject<(() => void) | undefined> | null>(null);

export function useAndroidBack(enabled: boolean, goBack: () => void) {
  const modalRef = useContext(ModalBack);
  const latest = useRef(goBack);
  useLayoutEffect(() => { latest.current = goBack; });
  useLayoutEffect(() => {
    if (Platform.OS !== 'android' || !enabled) return;
    const handle = () => { latest.current(); return true; };
    if (modalRef) {
      modalRef.current = handle;
      return () => { if (modalRef.current === handle) modalRef.current = undefined; };
    }
    const listener = BackHandler.addEventListener('hardwareBackPress', handle);
    return () => listener.remove();
  }, [enabled, modalRef]);
}
