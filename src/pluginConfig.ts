import type { ExternalPluginConfig } from '@windy/interfaces';

const config: ExternalPluginConfig = {
    name: 'windy-plugin-windyflight',
    version: '0.1.0',
    icon: '🔌',
    title: 'WindyFlight',
    description: 'VFR flight planning and vertical weather and cloud cross-sections.',
    author: 'Jet-A',
    repository: 'https://github.com/Jet-A/WindyFlight',
    listenToSingleclick: true,
    desktopUI: 'rhpane',
    desktopWidth: 510,
    mobileUI: 'fullscreen',
    routerPath: '/windyflight',
    private: true,
};

export default config;
