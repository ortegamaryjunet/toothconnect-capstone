module.exports = ({ config }) => {
  if (process.env.APP_VARIANT !== 'staging') return config;

  return {
    ...config,
    plugins: [...(config.plugins || []), './plugins/withStagingCleartextTraffic'],
  };
};
