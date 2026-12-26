import { useSyncExternalStore } from 'react';

// The isolated card has no Next server, image optimizer or player selection route.
export default function Image({ src, alt, className }) {
    return <img src={src} alt={alt} className={className} />;
}

export function useRouter() {
    return { push: () => window.dispatchEvent(new Event('preview-start')) };
}

function onPathChange(refresh) {
    window.addEventListener('hashchange', refresh);
    return () => window.removeEventListener('hashchange', refresh);
}

export const usePathname = () => useSyncExternalStore(onPathChange, () => location.hash.slice(1) || '/home');
export const useSearchParams = () => new URLSearchParams(location.search);
