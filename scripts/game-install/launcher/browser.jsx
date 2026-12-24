// The isolated card has no Next server, image optimizer or player selection route.
export default function Image({ src, alt, className }) {
    return <img src={src} alt={alt} className={className} />;
}

export function useRouter() {
    return { push: () => window.dispatchEvent(new Event('preview-start')) };
}

export const usePathname = () => '/home';
export const useSearchParams = () => new URLSearchParams();
