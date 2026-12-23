# Apps personales de Andrés

Colección de apps personales para el iPhone, instalables como una sola app.
La pantalla de inicio (`index.html`) lista las apps; cada una vive en su carpeta.

| App | Carpeta |
|---|---|
| Mejorar fotos y vídeos | `mejorar/` |
| Test de TDAH (cribado orientativo, no diagnóstico) | `tdah/` |

**Añadir una app nueva:** crear su carpeta con su `index.html` (puede usar `css/`, `js/` y `lib/`
compartidos), añadir su tarjeta en `index.html`, su carpeta en `.github/workflows/pages.yml`
y sus archivos en `sw.js`.

---

## Mejorar fotos y vídeos

App para **mejorar vídeos e imágenes de mala calidad** directamente en el iPhone.
Todo el procesamiento ocurre en el dispositivo: los archivos **no se suben a ningún servidor**.

## Qué hace

| Función | Cómo |
|---|---|
| Subir resolución (×2, ×4, 1080p, 4K) | IA Real-ESRGAN (`realesr-general-x4v3`) en la GPU con WebGPU |
| Velocidad (Rápida / Equilibrada / Máxima) | Ajusta a qué resolución trabaja la IA; en GPUs con fp16 se usa un modelo de media precisión (~2× más rápido) |
| Quitar ruido / pixelado | El mismo modelo, con un control de intensidad de la reducción de ruido |
| Color y nitidez | Brillo, contraste, saturación, calidez y nitidez (WebGL, en tiempo real) |
| Más fluidez | Duplica los FPS (p. ej. 30 → 60) con fotogramas intermedios fusionados (solo vídeo) |
| Imágenes | JPG, PNG, HEIC… con las mismas mejoras |

Los vídeos se exportan a MP4 (H.264) conservando el audio. El botón **Guardar / Compartir**
abre el menú de iOS para guardarlos en Fotos o Archivos.

## Instalar en el iPhone

1. Abre la URL de la app en **Safari**.
2. Pulsa **Compartir → Añadir a pantalla de inicio**.
3. La primera vez que uses la IA se descargan unos 35 MB (librería y modelo). Después funciona sin conexión.

## Consejos

- Usa **Probar 3 segundos** antes de procesar un vídeo largo: así ves el resultado y el tiempo estimado.
- La vista previa compara antes/después: arrastra la línea central y usa **Zoom** para ver detalle.
- Mantén la app abierta y la pantalla encendida mientras procesa (la app intenta evitar que se apague).
- La IA tarda: escalar ×4 un vídeo de baja resolución puede llevar varios segundos por fotograma.
  Para vídeos largos, prueba sin IA (solo color, nitidez y resolución), que es mucho más rápido.
- Añade `?cpu` a la URL para forzar la CPU si la GPU da problemas.

## Estructura

```
index.html, js/home.js       Inicio: lista de apps
mejorar/index.html           App de mejorar fotos y vídeos
css/, js/                    Interfaz (sin paso de compilación)
js/engine.js                 IA con ONNX Runtime Web (WebGPU → WASM)
js/pipeline.js               IA + tamaño final + ajustes de color
js/video.js                  Decodificar / codificar vídeo con Mediabunny (WebCodecs)
js/filters.js                Color y nitidez en WebGL2
models/                      Modelo Real-ESRGAN en ONNX: fp32 y fp16 (~5 MB cada uno)
lib/                         Mediabunny y ONNX Runtime Web (copias locales)
sw.js                        Caché para usarla sin conexión
```

El modelo ONNX combina `realesr-general-x4v3` y `realesr-general-wdn-x4v3`: el control
de "Reducción de ruido" interpola entre ambos pesos en tiempo real, igual que la opción
`-dn` de Real-ESRGAN.

## Licencias

- [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) (BSD-3-Clause), modelos `realesr-general-x4v3`.
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (MIT).
- [Mediabunny](https://github.com/Vanilagy/mediabunny) (MPL-2.0), ver `lib/LICENSE-mediabunny`.
