'use strict';

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./public/**/*.html', './public/**/*.js'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        'primary': '#181715',
        'on-primary': '#FFFFFF',
        'primary-container': '#32302E',
        'on-primary-container': '#F5F0EC',
        'secondary': '#625F4C',
        'on-secondary': '#FFFFFF',
        'secondary-container': '#E8E3CB',
        'on-secondary-container': '#333121',
        'background': '#F3F1EC',
        'on-background': '#181715',
        'surface': '#F3F1EC',
        'on-surface': '#181715',
        'surface-container-lowest': '#FFFFFF',
        'surface-container-low': '#EAE7E0',
        'surface-container': '#E2DFD7',
        'surface-container-high': '#D9D5CC',
        'on-surface-variant': '#494740',
        'outline': '#7A776F',
        'outline-variant': '#CBC6BD',
        'inverse-surface': '#181715',
        'inverse-on-surface': '#F4F0EF',
        'error': '#BA1A1A',
        'on-error': '#FFFFFF'
      },
      borderRadius: {
        'none': '0px',
        'sm': '2px',
        'DEFAULT': '0px',
        'md': '4px',
        'full': '9999px'
      },
      spacing: {
        'gutter-xs': '4px',
        'gutter-sm': '8px',
        'gutter-md': '16px',
        'gutter-lg': '24px',
        'gutter-xl': '32px',
        'section': '64px',
        'page-margin': '48px'
      },
      fontFamily: {
        'display': ['"Cormorant Garamond"', 'Georgia', 'serif'],
        'headline': ['"Cormorant Garamond"', 'Georgia', 'serif'],
        'title': ['"Karla"', 'sans-serif'],
        'body': ['"Karla"', 'sans-serif'],
        'label': ['"Karla"', 'sans-serif']
      },
      fontSize: {
        'display-lg': ['72px', { lineHeight: '76px', letterSpacing: '-1.5px', fontWeight: '400' }],
        'display-lg-mobile': ['32px', { lineHeight: '36px', letterSpacing: '-0.5px', fontWeight: '400' }],
        'headline-lg': ['48px', { lineHeight: '54px', letterSpacing: '-0.5px', fontWeight: '400' }],
        'headline-lg-mobile': ['28px', { lineHeight: '34px', letterSpacing: '-0.25px', fontWeight: '400' }],
        'headline-md': ['32px', { lineHeight: '38px', letterSpacing: '-0.25px', fontWeight: '500' }],
        'headline-sm': ['24px', { lineHeight: '30px', letterSpacing: '0px', fontWeight: '500' }],
        'title-md': ['16px', { lineHeight: '22px', letterSpacing: '0px', fontWeight: '600' }],
        'body-lg': ['16px', { lineHeight: '26px', letterSpacing: '0px', fontWeight: '400' }],
        'body-md': ['14px', { lineHeight: '22px', letterSpacing: '0px', fontWeight: '400' }],
        'label-lg': ['13px', { lineHeight: '18px', letterSpacing: '1.5px', fontWeight: '600' }],
        'label-md': ['12px', { lineHeight: '16px', letterSpacing: '1.2px', fontWeight: '500' }]
      },
      transitionDuration: {
        'state-change': '200ms',
        'image-reveal': '400ms'
      },
      transitionDelay: {
        'state-change': '0ms',
        'image-reveal': '0ms'
      },
      transitionTimingFunction: {
        'state-change': 'ease-out',
        'image-reveal': 'cubic-bezier(0.2, 0, 0, 1)'
      }
    }
  },
  plugins: [require('@tailwindcss/forms'), require('@tailwindcss/container-queries')]
};
