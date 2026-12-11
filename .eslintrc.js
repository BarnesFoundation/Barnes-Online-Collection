module.exports = {
  parser: "@babel/eslint-parser",
  parserOptions: {
    requireConfigFile: false,
    // CS-94: without a Babel config file the parser has no JSX support unless the preset is named here.
    babelOptions: { presets: ["@babel/preset-react"] },
    sourceType: "module",
    ecmaVersion: 2021,
    ecmaFeatures: {
      jsx: true,
    },
  },

  env: {
    browser: true,
    node: true,
    es6: true,
  },
  extends: ["eslint:recommended", "plugin:react/recommended", "prettier"],
  plugins: ["react"],
  rules: {
    "react/prop-types": "off",
    "no-unused-vars": "off",
    "no-mixed-spaces-and-tabs": "off",
    "react/no-unescaped-entities": "off",
    "no-control-regex": "off",
    "no-console": "off",
    "react/no-deprecated": "off",
    // Formatting is checked by Prettier itself in CI (CS-94), not through ESLint.
  },
  overrides: [
    {
      // Jest globals (describe, it, expect, jest) in test files.
      files: ["**/*.test.js", "**/*.test.jsx"],
      env: { jest: true },
    },
  ],
  settings: {
    react: { version: "detect" },

    "import/resolver": {
      node: {
        extensions: [".js", ".jsx", ".ts", ".tsx"],
      },
    },
  },
};
