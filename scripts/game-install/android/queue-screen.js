import React from 'react';
import { ScrollView, Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { linkClient, linkProtocol } from '@/data/client/link';
import { DownloadQueue } from '@/features/agent/components/game-install';
import { useGameInstall } from '@/features/agent/use-game-install';
import { getClientId, setAuthCredentials } from '@/utils/auth-utils';
import { saveControllerToken } from '@/data/link/controller-token';

async function connect() {
    const response = await fetch('https://localhost:18444/session', { headers: { 'Client-Id': await getClientId() } });
    if (!response.ok) throw Error('session');
    const { auth, controller } = await response.json();
    if (!await setAuthCredentials(auth)) throw Error('session changed');
    await saveControllerToken(controller);
}

export default function QueueScreen() {
    const { i18n } = useTranslation();
    const [device, setDevice] = React.useState();
    const [error, setError] = React.useState('');
    const transfer = useGameInstall(device?.id, !!device?.game_download, true, device?.permission_revision);
    React.useEffect(() => {
        let closed = false, timer;
        async function refresh() {
            const { devices } = await linkClient.devices();
            if (closed) return;
            const pc = devices.find(d => d.name === 'Demo PC' && d.role === 'member');
            if (!pc || linkProtocol() !== '8') throw Error('Member');
            setDevice(pc);
            timer = setTimeout(() => refresh().catch(() => setError('PC')), 1800);
        }
        i18n.changeLanguage('ko').then(connect).then(refresh).catch(() => setError('USB'));
        return () => { closed = true; clearTimeout(timer); };
    }, []);
    return <ScrollView style={{ backgroundColor: '#0d0d0e' }} contentContainerStyle={{ paddingVertical: 54, paddingHorizontal: 18, gap: 12 }}>
        <Text style={{ color: 'white', fontSize: 17 }}>Link 025 · USB 검수 · Member</Text>
        <Text style={{ color: '#cccccc' }}>시험용 파일만 사용합니다. 실제 게임은 설치되지 않습니다.</Text>
        {!!(error || transfer.error) && <Text style={{ color: 'white' }}>{error || transfer.error}</Text>}
        {transfer.data?.queue && <DownloadQueue transfer={transfer} busy={false} name="Demo PC" />}
    </ScrollView>;
}
