/** @type {import('next').NextConfig} */
const nextConfig = {
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
  // satoshipet.com's own icons where browsers look without reading the page
  // (history, typeahead, bookmarks). The middleware skips these file paths.
  async rewrites() {
    const satoshiPet = [{ type: 'host', value: '(www\\.)?(satoshipet\\.com|satoshi\\.pet)' }]
    return {
      beforeFiles: [
        { source: '/favicon.ico', has: satoshiPet, destination: '/satoshi-pet/favicon.ico' },
        { source: '/apple-touch-icon.png', has: satoshiPet, destination: '/satoshi-pet/apple-touch-icon.png' },
        { source: '/apple-touch-icon-precomposed.png', has: satoshiPet, destination: '/satoshi-pet/apple-touch-icon.png' },
      ],
    }
  },
  async redirects() {
    return [
      { source: '/dashboard', destination: '/', permanent: true },
      { source: '/molt', destination: '/docs', permanent: true },
      { source: '/ai', destination: '/docs', permanent: true },
      { source: '/agent', destination: '/docs', permanent: true },
      { source: '/mcp', destination: '/docs', permanent: true },
      { source: '/developers', destination: '/docs', permanent: false },
    ]
  },
  webpack: (config, { isServer }) => {
    // Suppress the webpack warning for Supabase Realtime library
    config.ignoreWarnings = [
      { module: /node_modules\/@supabase\/realtime-js/ },
    ]
    return config
  },
}

export default nextConfig
