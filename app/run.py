import uvicorn
import logging

if __name__ == "__main__":
    logging.info("🚀 Iniciando servidor FastAPI...")
    # O reload=True é ótimo para desenvolvimento
    # A string "app.main:app" é alterada para uma referência direta ao objeto.
    # Isso resolve problemas de 'ModuleNotFoundError' ao tornar a importação explícita.
    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=8000,
        reload=True,
        app_dir="app"  # Adicionamos esta linha para ajudar o Uvicorn a encontrar o diretório
    )