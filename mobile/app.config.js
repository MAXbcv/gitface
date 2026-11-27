const { existsSync } = require('node:fs');

module.exports = ({ config }) => {
  const firebaseFile =
    process.env.GOOGLE_SERVICES_JSON ||
    (existsSync('./google-services.json') ? './google-services.json' : undefined);

  return {
    ...config,
    android: {
      ...config.android,
      ...(firebaseFile ? { googleServicesFile: firebaseFile } : {}),
    },
  };
};
