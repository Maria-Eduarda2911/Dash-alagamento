import uvicorn

if __name__ == "__main__":
    # Esta é a forma padrão e mais estável de iniciar o Uvicorn para desenvolvimento.
    uvicorn.run(
        "app.main:app",
        host="127.0.0.1",
        port=8000,
        reload=True
    )