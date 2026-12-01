'use strict';

const personalCategories = new Map([
  ['Alimentación', { emoji: '🍽️', color: '#4fd1a5' }],
  ['Transporte', { emoji: '🚌', color: '#6b9fff' }],
  ['Vivienda', { emoji: '🏠', color: '#a78bfa' }],
  ['Salud', { emoji: '💊', color: '#f07070' }],
  ['Educación', { emoji: '📚', color: '#f0b84a' }],
  ['Entretenimiento', { emoji: '🎬', color: '#f472b6' }],
  ['Ropa', { emoji: '👗', color: '#38bdf8' }],
  ['Servicios', { emoji: '💡', color: '#fb923c' }],
  ['Gastos Hormiga', { emoji: '🐜', color: '#94a3b8', isAnt: true }],
  ['Otros', { emoji: '📦', color: '#64748b' }],
  ['Ingresos', { emoji: '💰', color: '#34d399' }],
]);

function personalCategory(name) {
  return { id: name || null, name: name || 'Sin categoría', emoji: name ? '🏷️' : '📦', color: '#64748b', isAnt: false, ...personalCategories.get(name) };
}

module.exports = { personalCategories, personalCategory };
