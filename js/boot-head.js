        (function () {
            // Temas: 'default' (Padrão), 'light' (Claro) e 'black' (Dark, preto puro)
            window.__applyTheme = function (t) {
                const h = document.documentElement;
                h.classList.toggle('dark', t !== 'light');
                h.classList.toggle('theme-black', t === 'black');
                const m = document.querySelector('meta[name="theme-color"]');
                if (m) m.setAttribute('content', t === 'light' ? '#f3f4f6' : t === 'black' ? '#000000' : '#0e1118');
            };
            try {
                let saved = localStorage.getItem('financas_pro_theme_v2');
                if (!saved) saved = localStorage.getItem('financas_pro_theme_v1') === 'light' ? 'light' : 'default';
                window.__applyTheme(saved);
                if (localStorage.getItem('financas_pro_privacy_v1') === '1') document.documentElement.classList.add('privacy-blur');
            } catch (e) { /* armazenamento indisponível (modo privado): usa o tema padrão */ }
        })();
