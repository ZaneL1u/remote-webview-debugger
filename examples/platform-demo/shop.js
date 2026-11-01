// Shared helpers of the demo shop.
var Shop = (function () {
  function loadProducts() {
    return fetch('api/products.json').then(function (res) {
      if (!res.ok) throw new Error('商品数据加载失败：' + res.status);
      return res.json();
    });
  }
  function money(n) {
    return '¥' + Number(n).toFixed(2);
  }
  function query(name) {
    return new URLSearchParams(location.search).get(name);
  }
  function toast(text) {
    var el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.className = 'show';
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { el.className = ''; }, 2200);
  }
  return { loadProducts: loadProducts, money: money, query: query, toast: toast };
})();
