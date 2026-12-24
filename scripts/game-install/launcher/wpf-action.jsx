import { createContext, useContext } from 'react';
import { SoftwareCardAction as NativeAction } from '@/features/home/components/software-card-action';
import { SoftwareProgressControl } from '@/features/software';

export const RemoteJob = createContext(null);

// This bundle has no sensor or setup flow. The fixture never forwards a start intent.
export const useHomeDeviceReadiness = () => 'ready';
export const useResolveHomeSetup = () => () => {};

export function label(job) {
    if (!job) return '업데이트 가능';
    if (job.phase === 'downloading' && job.resumed) return '이어받는 중';
    const setup = job.release_id?.startsWith('fixture-gameday-setup-');
    if (job.reason === 'canceled') return setup ? '신규 설치 취소됨' : '업데이트 취소됨';
    if (job.reason === 'file_corrupt') return '파일 확인 실패';
    return {
        downloading: '다운로드 중', paused: '일시 정지됨', interrupted: '다운로드 중단',
        verifying: '파일 확인 중', permitted: '설치 준비 중', installing: '설치 중',
        checking: '설치 결과 확인 중', unknown: '결과 미확인', stopped: '설치 전 중단',
        failed: '설치 실패', repair_required: '복구 필요', completed: setup ? '신규 설치 완료' : '업데이트 완료',
    }[job.phase];
}

export function SoftwareCardAction(props) {
    const job = useContext(RemoteJob);
    if (!job || props.software !== 'Gameday') return <NativeAction {...props} />;
    if (['failed', 'stopped', 'repair_required', 'completed'].includes(job.phase))
        return <div className="trial-state" role="status">{label(job)}</div>;
    if (job.phase === 'downloading' && !job.resumed) return <SoftwareProgressControl {...props} />;
    const progress = <SoftwareProgressControl {...props} phaseLabel={label(job)} />;
    if (['paused', 'interrupted', 'downloading'].includes(job.phase))
        return <div className="trial-transfer">{progress}</div>;
    return progress;
}
