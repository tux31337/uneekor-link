import { createContext, useContext } from 'react';
import { SoftwareCardAction as LauncherAction } from '@/features/home/components/software-card-action';
import { SoftwareProgressControl } from '@/features/software';

export const Preview = createContext(null);

export function SoftwareCardAction(props) {
    const { current: { stage, label }, sync, sending } = useContext(Preview);
    const cancel = () => props.onIntent('cancelDownload');
    const retry = () => props.onIntent('update');
    const button = (text, click) => (
        <button className="trial-button" disabled={sending} onClick={click}>{text}</button>
    );
    switch (stage) {
        case 'idle':
        case 'installing':
            return <LauncherAction {...props} />;
        case 'downloading':
            return <>
                <LauncherAction {...props} />
                {button('일시 정지', () => sync('pause'))}
            </>;
        case 'completed':
            return null;
        default:
            return <>
                {['failed', 'stopped'].includes(stage)
                    ? <strong role="status">{label}</strong>
                    : <SoftwareProgressControl {...props} phaseLabel={label} />}
                {['interrupted', 'paused'].includes(stage) && button('이어받기', () => sync('resume'))}
                {['interrupted', 'paused', 'verifying'].includes(stage) && button('다운로드 취소', cancel)}
                {['failed', 'stopped'].includes(stage) && button('다시 시도', retry)}
                {stage === 'unknown' && button('결과 다시 조회', () => sync('lookup'))}
            </>;
    }
}
