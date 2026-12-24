"""
servidor.py — Servidor local de la app (igual que `python -m http.server`).

La única diferencia: le pide al navegador que SIEMPRE compruebe si hay una
versión nueva de los archivos. Sin esto, tras actualizar la app el
navegador puede seguir usando el app.js viejo de su caché y las mejoras
no aparecen hasta forzar la recarga (Ctrl + F5).

Si el archivo no cambió, el servidor responde "304: sin cambios" y el
navegador usa su copia, así que no se pierde velocidad.
"""
import http.server
import os
import socket
import sys

PUERTO = int(sys.argv[1]) if len(sys.argv) > 1 else 8123


class SinCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()


class DobleProtocolo(http.server.ThreadingHTTPServer):
    """Escucha en IPv4 e IPv6 a la vez, como `python -m http.server`.
    En Windows "localhost" suele resolverse primero a IPv6 (::1); si solo
    escucháramos en IPv4, cada petición esperaría a que ese intento falle."""
    address_family = socket.AF_INET6

    def server_bind(self):
        self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        super().server_bind()


if __name__ == '__main__':
    # Servimos la carpeta donde está este archivo, se lance desde donde se lance.
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    print(f'Sirviendo en http://localhost:{PUERTO}/index.html  (Ctrl + C para apagar)', flush=True)
    DobleProtocolo(('::', PUERTO), SinCache).serve_forever()
