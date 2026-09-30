"""
Cache Redis (Upstash) para as rotas, feito direto com o cliente redis.

Diferenças em relação ao decorador do fastapi-cache:
  - Respostas "degradadas" (ex.: a APAC falhou e a chuva veio vazia) NÃO ficam 5 minutos no cache:
    recebem um TTL curto (expire_degradado) ou nem são guardadas. Assim uma falha momentânea da APAC
    não vira "todos os bairros iguais, sem chuva" para todo mundo por 5 minutos.
  - A resposta de um cache-hit informa "cache": {"hit": true, "idade_s": N}, para dar para ver no
    JSON se o que chegou foi calculado agora ou veio do cache.
  - Funciona em serverless: o Redis é conectado sob demanda (o evento "lifespan" nem sempre roda na
    Vercel) e, se a conexão cair entre invocações, reconecta na requisição seguinte.
As rotas decoradas devem devolver dict ou list (JSON puro), nunca um objeto Response.
"""
import functools
import json
import logging
import time
from typing import Any, Callable, Optional

from .settings import settings

logger = logging.getLogger(__name__)

PREFIXO = "smar"
INTERVALO_RETENTATIVA_S = 60

_redis = None
_ultima_tentativa = 0.0


async def garantir_cache() -> bool:
    """Conecta ao Redis se ainda não estiver conectado. Retorna True se o cache está disponível."""
    global _redis, _ultima_tentativa
    if _redis is not None:
        return True
    url = getattr(settings, "REDIS_URL", None)
    if not url:
        return False
    agora = time.monotonic()
    if _ultima_tentativa and agora - _ultima_tentativa < INTERVALO_RETENTATIVA_S:
        return False
    _ultima_tentativa = agora
    try:
        import redis.asyncio as redis  # importado aqui para o módulo poder ser testado sem redis instalado
        cliente = redis.from_url(
            url, encoding="utf-8", decode_responses=True,
            socket_connect_timeout=3, socket_timeout=3,
        )
        await cliente.ping()
        _redis = cliente
        logger.info("✅ Cache Redis conectado.")
        return True
    except Exception as e:
        logger.warning(f"⚠️ Não foi possível conectar ao Redis: {type(e).__name__}: {e}. O cache estará desativado.")
        return False


def _descartar_conexao(e: BaseException) -> None:
    """Depois de um erro do Redis, esquece a conexão para reconectar na próxima requisição."""
    global _redis, _ultima_tentativa
    logger.warning(f"⚠️ Erro no Redis ({type(e).__name__}: {e}); reconectando na próxima requisição.")
    _redis = None
    _ultima_tentativa = 0.0


async def limpar_namespace(namespace: str) -> None:
    """Apaga todas as chaves de um namespace (não faz nada se o cache não estiver disponível)."""
    if not await garantir_cache():
        return
    cliente = _redis
    try:
        chaves = [k async for k in cliente.scan_iter(match=f"{PREFIXO}:{namespace}:*")]
        if chaves:
            await cliente.delete(*chaves)
    except Exception as e:
        _descartar_conexao(e)


async def limpar_cache_dados() -> None:
    """Invalida o cache de /api/dados."""
    await limpar_namespace("dados_bairros")


def safe_cache(
    expire: int,
    namespace: str,
    cachear_se: Optional[Callable[[Any], bool]] = None,
    expire_degradado: int = 20,
):
    """
    Cache de resposta. `cachear_se(resultado)` diz se o resultado é "saudável"; se não for, ele fica
    só `expire_degradado` segundos no cache (0 = não guarda). Sem Redis, a função roda sem cache.
    """
    def decorator(func):
        chave = f"{PREFIXO}:{namespace}:{func.__name__}"

        @functools.wraps(func)
        async def wrapper(*args, **kwargs):
            if not await garantir_cache():
                logger.warning("Cache desativado. Executando função sem cache.")
                return await func(*args, **kwargs)

            cliente = _redis

            # 1) tenta o cache
            try:
                bruto = await cliente.get(chave)
                if bruto:
                    envelope = json.loads(bruto)
                    dados = envelope["d"]
                    if isinstance(dados, dict):
                        dados = {**dados, "cache": {"hit": True, "idade_s": round(time.time() - envelope["t"])}}
                    return dados
            except Exception as e:
                _descartar_conexao(e)
                cliente = None

            # 2) calcula (se a função levantar HTTPException etc., nada é guardado)
            resultado = await func(*args, **kwargs)

            # 3) guarda: TTL cheio só se o resultado for saudável
            saudavel = True if cachear_se is None else bool(cachear_se(resultado))
            ttl = expire if saudavel else expire_degradado
            if cliente is not None and ttl:
                try:
                    envelope = json.dumps({"t": time.time(), "d": resultado}, default=str)
                    await cliente.set(chave, envelope, ex=ttl)
                    if not saudavel:
                        logger.warning(f"⚠️ Resposta degradada guardada por apenas {ttl}s ({namespace}).")
                except Exception as e:
                    _descartar_conexao(e)

            if isinstance(resultado, dict):
                resultado = {**resultado, "cache": {"hit": False, "idade_s": 0}}
            return resultado

        return wrapper
    return decorator
