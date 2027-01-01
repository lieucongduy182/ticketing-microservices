/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'domain-is-pure',
      comment: 'domain imports no framework, driver or other layer',
      severity: 'error',
      from: { path: '(^|/)src/domain/' },
      to: {
        path: [
          '^@nestjs/',
          '(^|/)node_modules/@nestjs/',
          '(^|/)node_modules/drizzle-orm',
          '(^|/)node_modules/pg/',
          '(^|/)src/(application|infrastructure|interface)/',
        ],
      },
    },
    {
      name: 'application-no-infra',
      comment: 'application depends on domain only, never on infrastructure or interface',
      severity: 'error',
      from: { path: '(^|/)src/application/' },
      to: { path: '(^|/)src/(infrastructure|interface)/' },
    },
    {
      name: 'no-cross-service-import',
      comment: 'services talk over gRPC, never by importing each other',
      severity: 'error',
      from: { path: '(^|/)services/([^/]+)/' },
      to: { path: '(^|/)services/([^/]+)/', pathNot: '(^|/)services/$2/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'require', 'node', 'default'] },
  },
};
