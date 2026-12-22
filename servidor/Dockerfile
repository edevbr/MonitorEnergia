FROM node:24-alpine
WORKDIR /app
ENV TZ=America/Sao_Paulo
COPY *.mjs ./
COPY public ./public
RUN mkdir -p /app/data
EXPOSE 8787
CMD ["node", "server.mjs"]
