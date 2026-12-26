// The API 31 emulator sometimes exposes no rear camera to VisionCamera. In that case
// provide only the scanned text. The app still previews the claim and requires PC approval.
const React = require('react');
const { TextInput } = require('react-native');
const { useCameraDevice } = require('react-native-vision-camera');
const Camera = require('./original-camera').default;

module.exports = function TrialCamera(props) {
    const back = useCameraDevice('back');
    if (back || !__DEV__) return React.createElement(Camera, props);
    return React.createElement(TextInput, {
        accessibilityLabel: 'Simulated scanner',
        placeholder: 'Simulated scanner',
        autoCapitalize: 'none',
        autoCorrect: false,
        secureTextEntry: true,
        style: { height: 64, backgroundColor: 'white', color: 'black' },
        onChangeText(value) {
            if (props.active && /^uneekor-link:register:v2:[0-9a-f]{64}$/.test(value)) props.onScan(value);
        },
    });
};
