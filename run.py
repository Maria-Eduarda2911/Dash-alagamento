import sys
import os
import uvicorn

# Adiciona o diretório atual ao caminho de busca do Python para reconhecer a pasta 'app'
sys.path.insert(0, os.path.abspath(os.path.dirname(__file__)))

if __name__ == "__main__":
    uvicorn.run(
        "app.main:app",
        host="127.0.0.1",
        port=8000,
        reload=True
    )