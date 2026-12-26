// Only bundled into Link 027 DEV. The app's normal QR hook receives its own session.
const React = require('react');
const { View, Button, Image, Text } = require('react-native');
const { useQrLogin } = require('@/hooks/use-qr-login');
const Login = require('./original-login').default;
function Code() {
    const { qrUrl, status } = useQrLogin();
    return React.createElement(View, { style: { flex: 1, alignItems: 'center', justifyContent: 'center' } },
        React.createElement(Text, { style: { color: 'white', marginBottom: 24 } }, 'Link 027 DEV · QR · ' + status),
        status === 'waiting' && qrUrl && React.createElement(Image, {
            source: { uri: qrUrl }, style: { width: 288, height: 288, backgroundColor: 'white' },
        }));
}
module.exports = function TrialLogin(props) {
    const [qr, toggle] = React.useState(false);
    return React.createElement(View, { style: { flex: 1, backgroundColor: '#0c1017' } },
        qr ? React.createElement(Code) : React.createElement(Login, props),
        React.createElement(View, { style: { marginBottom: 42, marginHorizontal: 36 } },
            React.createElement(Button, { title: qr ? 'Back' : 'Link 027 DEV · QR', onPress: () => toggle(!qr) })));
};
