import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { Platform } from 'react-native';

import { getAuthCredentials, getAuthGeneration, getClientId } from '@/utils/auth-utils';
import Config from '@/utils/config';

import { watch } from './link-account-logout';
import { active } from './link-account-report';

export async function checkApp(profile: { account_uid: string; client_id?: string }) {
    if (!active() || !__DEV__ || Platform.OS !== 'android' || Config.REST_API_ENDPOINT !== 'https://api-v2.golfsvc.com/v2') return;
    const generation = getAuthGeneration();
    const { authData } = await getAuthCredentials();
    const clientId = await getClientId();
    if (!authData || authData.account_uid !== profile.account_uid || clientId !== profile.client_id) return;
    await watch(profile.account_uid, clientId, authData.access_token, Config.API_KEY,
        (value) => digestStringAsync(CryptoDigestAlgorithm.SHA256, value),
        () => generation === getAuthGeneration());
}
