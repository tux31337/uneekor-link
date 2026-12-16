import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { Platform } from 'react-native';

import { getAuthCredentials, getAuthGeneration, getClientId } from '@/utils/auth-utils';
import Config from '@/utils/config';

import { active, report } from './link-account-report';

export async function checkApp(profile: { account_uid: string; client_id?: string }) {
    if (!active() || !__DEV__ || Platform.OS !== 'android' || Config.REST_API_ENDPOINT !== 'https://api-v2.golfsvc.com/v2') return;
    const generation = getAuthGeneration();
    const { authData } = await getAuthCredentials();
    if (!authData) return;
    await report(
        profile,
        authData.account_uid,
        await getClientId(),
        (value) => digestStringAsync(CryptoDigestAlgorithm.SHA256, value),
        () => generation === getAuthGeneration(),
    );
}
