/** @type {import('next').NextConfig} */
const nextConfig = {
  // Os testes e2e (pasta e2e/) sobem uma segunda instância sem mexer no .next do servidor de desenvolvimento
  distDir: process.env.NEXT_DIST_DIR || '.next',
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: true,
  },
}

module.exports = nextConfig
